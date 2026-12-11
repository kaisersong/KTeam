import { useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { activityCues, activityForBot, groupMessageImpulses, groupWorkActivity, type ActivityImpulse, type GroupWork } from "../../src/protocol/group-activity";
import { MobileAvatar } from "./avatar";

type Member = { id: string; name: string; isAssistant?: boolean };

export function MobileGroupActivity({ roomId, members, messages, work, online, fresh, motion, muted, accent }:{
  roomId: string; members: Member[]; messages: Parameters<typeof groupMessageImpulses>[2];
  work?: GroupWork; online: boolean; fresh: boolean; motion: boolean; muted: string; accent: string;
}) {
  const ids = useMemo(() => new Set(members.map(member => member.id)), [members]);
  const [pulse, setPulse] = useState<ActivityImpulse>();
  const [, setClock] = useState(0);
  const previous = useRef<number | undefined>(undefined);
  const seen = useRef(new Set<string>());
  const ready = online && fresh && !!work;
  useEffect(() => {
    const sequence = messages.at(-1)?.roomSequence ?? 0;
    if (!ready || !motion) {
      previous.current = undefined;
      setPulse(undefined);
      return;
    }
    const after = previous.current;
    previous.current = Math.max(sequence, after ?? 0);
    const latest = groupMessageImpulses(roomId, ids, messages, after ?? sequence, Date.now(), seen.current, after !== undefined).at(-1);
    if (latest) setPulse(latest);
  }, [ids, messages, motion, ready, roomId]);
  useEffect(() => {
    if (!pulse) return;
    const timer = setTimeout(() => setPulse(undefined), 800);
    return () => clearTimeout(timer);
  }, [pulse]);

  const now = Date.now();
  const activity = useMemo(() => ready ? groupWorkActivity(roomId, ids, work ?? {}, Date.now()) : new Map(), [ids, ready, roomId, work]);
  const nextExpiry = [...activity.values()].reduce((next, item) => item.until > now ? Math.min(next, item.until) : next, Infinity);
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(() => setClock(value => value + 1), Math.max(0, nextExpiry - Date.now()));
    return () => clearTimeout(timer);
  }, [nextExpiry]);
  if (!members.length) return null;

  const frame = { members: [...ids], work: activity, ready, complete: ready && !work?.activeLimited, impulses: [] };
  const visible = members.slice(0, 8).map(member => ({ ...member, kind:
    activityForBot(frame, member.id, online ? "online" : "offline", now) }));
  const animated = visible.filter(member => !["idle", "attention", "unknown", "offline"].includes(member.kind)).slice(0, 2);
  const spare = members.length - visible.length;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityLabel="群成员动态"
      style={styles.scroll} contentContainerStyle={styles.rail}>
      {visible.map((member, index) => {
        const speaking = ready && pulse?.bots[0] === member.id && member.kind !== "attention";
        const cue = speaking ? "group" : member.kind;
        const move = motion && ready && (speaking || animated.some(value => value.id === member.id) ||
          (!animated.length && index === 0 && cue === "idle"));
        return <View key={member.id} style={styles.actor}>
          <MobileAvatar {...member} size={39} cue={cue} motion={move} motionKey={speaking ? pulse?.id : undefined} />
          {!['idle','unknown','offline'].includes(cue) && (
            <Text accessibilityElementsHidden importantForAccessibility="no" style={[styles.cue, {color: accent}]}>{activityCues[cue].symbol}</Text>
          )}
          <Text numberOfLines={1} style={[styles.name, {color: muted}]}>{member.name}</Text>
        </View>;
      })}
      {spare > 0 && <Text style={[styles.more, {color: muted}]} accessibilityLabel={`另有 ${spare} 位成员`}>+{spare}</Text>}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0, flexShrink: 0 },
  rail: { flexGrow: 1, justifyContent: "center", alignItems: "center", gap: 5, paddingHorizontal: 16, paddingBottom: 8 },
  actor: { width: 59, gap: 2, alignItems: "center" },
  cue: { position: "absolute", top: 0, right: 2, fontSize: 12 },
  name: { fontSize: 11, maxWidth: "100%" },
  more: { fontSize: 12, paddingHorizontal: 7 },
});
