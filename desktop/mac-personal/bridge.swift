import AppKit
import CoreLocation
import CryptoKit
import EventKit
import MapKit

private struct BridgeError: Error {
    let code: String
    init(_ code: String) { self.code = "mac_personal_" + code }
}

private struct Content: Decodable {
    let kind: String
    let title: String
    let notes: String
    let location: String
    let start: String?
    let end: String?
    let due: String?
}

private struct Command: Decodable {
    let action: String
    let start: String?
    let end: String?
    let id: String?
    let kind: String?
    let query: String?
    let expectedVersion: String?
    let content: Content?
}

private struct Target: Codable, Equatable {
    let calendar: String
    let calendarId: String
    let id: String?
    let version: String?

    var json: [String: Any] {
        ["calendar": calendar, "calendarId": calendarId, "id": nullable(id), "version": nullable(version)]
    }
}

private struct Request: Decodable {
    let version: Int
    let operation: String
    let capability: String
    let command: Command?
    let target: Target?
}

private func nullable<T>(_ value: T?) -> Any {
    if let value { return value }
    return NSNull()
}

@MainActor
private final class Bridge: NSObject, CLLocationManagerDelegate {
    private lazy var store = EKEventStore()
    private lazy var location = CLLocationManager()
    private let iso = ISO8601DateFormatter()
    private var locationReply: CheckedContinuation<Void, Never>?

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if manager.authorizationStatus != .notDetermined { finishLocationRequest() }
    }

    private func finishLocationRequest() {
        let reply = locationReply
        locationReply = nil
        reply?.resume()
    }

    private func entity(_ capability: String) -> EKEntityType? {
        switch capability {
        case "event": return .event
        case "reminder": return .reminder
        default: return nil
        }
    }

    private func status(_ capability: String) -> String {
        if let type = entity(capability) {
            let value = EKEventStore.authorizationStatus(for: type)
            if #available(macOS 14, *) {
                if value == .fullAccess { return "granted" }
            } else if value == .authorized {
                return "granted"
            }
            return value == .notDetermined ? "undetermined" : "denied"
        }
        switch location.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse: return "granted"
        case .notDetermined: return "undetermined"
        default: return "denied"
        }
    }

    private func require(_ capability: String) throws {
        guard status(capability) == "granted" else { throw BridgeError("denied") }
    }

    private func request(_ capability: String) async throws -> String {
        if let type = entity(capability) {
            if status(capability) != "granted" {
                // Repeated requests may return the current TCC decision without showing another dialog.
                if #available(macOS 14, *) {
                    if type == .event { _ = try? await store.requestFullAccessToEvents() }
                    else { _ = try? await store.requestFullAccessToReminders() }
                } else {
                    _ = try? await store.requestAccess(to: type)
                }
            }
        } else if status(capability) == "undetermined" {
            NSApp.setActivationPolicy(.accessory)
            NSApp.activate(ignoringOtherApps: true)
            location.delegate = self
            await withCheckedContinuation { reply in
                locationReply = reply
                location.requestWhenInUseAuthorization()
                Task { @MainActor in
                    try? await Task.sleep(nanoseconds: 90_000_000_000)
                    finishLocationRequest()
                }
            }
        }
        return status(capability)
    }

    private func date(_ value: String?) throws -> Date {
        guard let value, let result = iso.date(from: value) else { throw BridgeError("invalid") }
        return result
    }

    private func item(_ kind: String, id: String) throws -> EKCalendarItem {
        if kind == "event", let event = store.event(withIdentifier: id) { return event }
        if kind == "reminder", let reminder = store.calendarItem(withIdentifier: id) as? EKReminder { return reminder }
        throw BridgeError("missing")
    }

    private func fields(_ item: EKCalendarItem, details: Bool) -> [String: Any] {
        var result: [String: Any] = ["title": item.title ?? "", "calendar": item.calendar.title]
        if details {
            result["notes"] = item.notes ?? ""
            result["location"] = item.location ?? ""
        }
        if let event = item as? EKEvent {
            result["id"] = event.eventIdentifier
            result["start"] = iso.string(from: event.startDate)
            result["end"] = iso.string(from: event.endDate)
            result["allDay"] = event.isAllDay
        } else if let reminder = item as? EKReminder {
            result["id"] = reminder.calendarItemIdentifier
            result["completed"] = reminder.isCompleted
            result["due"] = nullable(reminder.dueDateComponents?.date.map { iso.string(from: $0) })
            result["dueComponents"] = nullable(reminder.dueDateComponents.map { String(describing: $0) })
        }
        return result
    }

    private func version(_ item: EKCalendarItem) throws -> String {
        var facts = fields(item, details: true)
        facts["calendarId"] = item.calendar.calendarIdentifier
        facts["modified"] = nullable(item.lastModifiedDate?.timeIntervalSinceReferenceDate)
        facts["timeZone"] = nullable(item.timeZone?.identifier)
        let data = try JSONSerialization.data(withJSONObject: facts, options: [.sortedKeys])
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private func read(_ capability: String, _ command: Command) async throws -> Any {
        switch command.action {
        case "events":
            let start = try date(command.start), end = try date(command.end)
            guard capability == "event", end > start, end.timeIntervalSince(start) <= 31 * 86400
            else { throw BridgeError("invalid") }
            let rows = store.events(matching: store.predicateForEvents(withStart: start, end: end, calendars: nil))
                .sorted { $0.startDate < $1.startDate }
            return ["items": rows.prefix(50).map { fields($0, details: false) }, "hasMore": rows.count > 50]
        case "reminders":
            guard capability == "reminder" else { throw BridgeError("invalid") }
            let predicate = store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: nil)
            let rows: [EKReminder]? = await withCheckedContinuation { reply in
                _ = store.fetchReminders(matching: predicate) { reply.resume(returning: $0) }
            }
            guard let rows else { throw BridgeError("unavailable") }
            return ["items": rows.prefix(50).map { fields($0, details: false) }, "hasMore": rows.count > 50]
        case "read":
            guard let id = command.id, command.kind == capability, entity(capability) != nil
            else { throw BridgeError("invalid") }
            let target = try item(capability, id: id)
            var result = fields(target, details: true)
            result["version"] = try version(target)
            return result
        case "places":
            guard capability == "location", let query = command.query, !query.isEmpty
            else { throw BridgeError("invalid") }
            let request = MKLocalSearch.Request()
            request.naturalLanguageQuery = query
            let result = try await MKLocalSearch(request: request).start()
            return result.mapItems.prefix(8).compactMap { place -> [String: String]? in
                guard let name = place.name else { return nil }
                return ["name": name, "address": place.placemark.title ?? name]
            }
        default: throw BridgeError("invalid")
        }
    }

    private func write(_ request: Request, _ command: Command) throws -> Any {
        guard command.action == "write", let content = command.content,
              let entity = entity(content.kind), content.kind == request.capability,
              !content.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { throw BridgeError("invalid") }
        if !content.location.isEmpty { try require("location") }
        let target: EKCalendarItem
        let calendar: EKCalendar
        let currentVersion: String?
        if let id = command.id {
            target = try item(content.kind, id: id)
            calendar = target.calendar
            currentVersion = try version(target)
            if target.hasRecurrenceRules || (target as? EKEvent)?.isDetached == true ||
                (target as? EKEvent)?.hasAttendees == true || (target as? EKEvent)?.isAllDay == true {
                throw BridgeError("read_only")
            }
        } else {
            let destination = entity == .event ? store.defaultCalendarForNewEvents : store.defaultCalendarForNewReminders()
            guard let destination else { throw BridgeError("missing") }
            calendar = destination
            target = entity == .event ? EKEvent(eventStore: store) : EKReminder(eventStore: store)
            currentVersion = nil
        }
        guard calendar.allowsContentModifications else { throw BridgeError("read_only") }
        guard currentVersion == command.expectedVersion else { throw BridgeError("changed") }
        let review = Target(calendar: calendar.title, calendarId: calendar.calendarIdentifier,
                            id: command.id, version: currentVersion)
        if request.operation == "prepare" { return review.json }
        guard request.target == review else { throw BridgeError("changed") }
        if command.id == nil { target.calendar = calendar }
        target.title = content.title
        target.notes = content.notes.isEmpty ? nil : content.notes
        target.location = content.location.isEmpty ? nil : content.location
        if let event = target as? EKEvent {
            let start = try date(content.start), end = try date(content.end)
            guard start < end else { throw BridgeError("invalid") }
            event.startDate = start
            event.endDate = end
            try require("event")
            if !content.location.isEmpty { try require("location") }
            do { try store.save(event, span: .thisEvent, commit: true) }
            catch { throw BridgeError("write_unknown") }
            return ["id": event.eventIdentifier ?? "", "version": try version(event)]
        }
        guard let reminder = target as? EKReminder else { throw BridgeError("invalid") }
        if let due = content.due {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = TimeZone(secondsFromGMT: 0)!
            reminder.dueDateComponents = calendar.dateComponents(in: calendar.timeZone, from: try date(due))
        } else {
            reminder.dueDateComponents = nil
        }
        try require("reminder")
        if !content.location.isEmpty { try require("location") }
        do { try store.save(reminder, commit: true) }
        catch { throw BridgeError("write_unknown") }
        return ["id": reminder.calendarItemIdentifier, "version": try version(reminder)]
    }

    func run(_ input: Request) async throws -> Any {
        guard input.version == 1, entity(input.capability) != nil || input.capability == "location"
        else { throw BridgeError("invalid") }
        switch input.operation {
        case "status": return status(input.capability)
        case "request": return try await request(input.capability)
        case "run", "prepare", "commit":
            try require(input.capability)
            guard let command = input.command else { throw BridgeError("invalid") }
            if input.operation != "run" { return try write(input, command) }
            let value = try await read(input.capability, command)
            try require(input.capability)
            return value
        default: throw BridgeError("invalid")
        }
    }
}

private func reply(_ value: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: ["version": 1].merging(value) { _, new in new }) {
        FileHandle.standardOutput.write(data)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
Task { @MainActor in
    guard let parent = NSRunningApplication(processIdentifier: getppid()),
          parent.bundleIdentifier == "com.kteam.desktop",
          parent.bundleURL?.standardizedFileURL == Bundle.main.bundleURL
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().standardizedFileURL
    else {
        reply(["error": "mac_personal_unavailable"])
        exit(0)
    }
    var committing = false
    do {
        let data = FileHandle.standardInput.readDataToEndOfFile()
        let input = try JSONDecoder().decode(Request.self, from: data)
        committing = input.operation == "commit"
        let bridge = Bridge()
        let value = try await bridge.run(input)
        reply(["result": value])
    } catch let error as BridgeError {
        reply(["error": error.code])
    } catch {
        reply(["error": committing ? "mac_personal_write_unknown" : "mac_personal_unavailable"])
    }
    exit(0)
}
app.run()
