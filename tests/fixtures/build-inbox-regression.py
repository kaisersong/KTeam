import hashlib
import importlib.util
import json
import plistlib
import subprocess
import threading
import tempfile
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch


source = Path(__file__).resolve().parents[2] / 'desktop/skills/kteam-collaboration/build-inbox.py'
sys.path.insert(0, str(source.parent))
spec = importlib.util.spec_from_file_location('inbox', source)
inbox = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inbox)


class Recovery(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.config = dict(link='approved', room='dm', bot='worker', cutover=12,
                           workspace=str(self.directory), buildDir=str(self.directory))
        (self.directory / 'config.json').write_text(json.dumps(self.config))
        self.worker = inbox.Inbox(self.directory)
        self.item = dict(messageId='new', roomSequence=13, text='你好', answered=False)
        self.page = dict(connection=dict(id='approved', roomId='dm', botId='worker'),
                         roomId='dm', requests=[self.item], messages=[self.item], paused=False)

    def test_pause_cutover_and_room(self):
        self.worker.agent = Mock(return_value=self.page)
        self.worker.route_item = Mock()
        self.page['paused'] = True
        with patch.object(inbox.time, 'sleep'):
            self.worker.poll()
        self.worker.route_item.assert_not_called()
        self.page['paused'] = False
        self.item['roomSequence'] = 12
        self.worker.poll()
        self.worker.route_item.assert_not_called()
        self.item['roomSequence'] = 13
        self.page['roomId'] = 'different-room'
        with self.assertRaises(inbox.InboxError):
            self.worker.poll()
        self.worker.route_item.assert_not_called()
        self.page['roomId'] = 'dm'
        self.worker.poll()
        self.worker.route_item.assert_called_once_with(self.item)

    def test_dispatched_turn_and_ack_are_reconciled(self):
        client = Mock()
        client.call.side_effect = inbox.InboxError('provider_closed')
        self.worker.open_session = Mock(return_value=client)
        self.worker.state['session'] = 'test'
        self.worker.config['provider'] = '/usr/bin/true'
        self.worker.agent = Mock(return_value=self.page)
        with self.assertRaises(inbox.InboxError):
            self.worker.handle(self.item)
        recovered = inbox.Inbox(self.directory)
        recovered.open_session = Mock(side_effect=AssertionError('executed twice'))
        recovered.read_reply = Mock(side_effect=['', '确认正文'])
        with self.assertRaises(inbox.InboxError):
            recovered.handle(self.item)
        recovered.agent = Mock(side_effect=inbox.InboxError('receipt_unconfirmed'))
        with self.assertRaises(inbox.InboxError):
            recovered.handle(self.item)
        recovered = inbox.Inbox(self.directory)
        recovered.read_reply = Mock(side_effect=AssertionError('changed original answer'))
        def retry(command, *args):
            self.assertEqual(command, 'reply')
            self.assertEqual(args[:4], ('--room', 'dm', '--origin', 'new'))
            self.assertEqual(Path(args[-1]).read_text(), '确认正文')
            return {'ok': True, 'messageId': 'original-receipt'}
        recovered.agent = retry
        recovered.handle(self.item)
        self.assertEqual(recovered.state['cursor'], 13)
        self.assertNotIn('pending', recovered.state)

    def test_export_correlates_only_completed_answer(self):
        directory = str(self.directory)
        user = {'info': {'role': 'user', 'id': 'user1'}, 'parts': [{'type': 'text', 'text': '来信'}]}
        reply = {'info': {'role': 'assistant', 'parentID': 'user1', 'finish': 'stop'},
                 'parts': [{'type': 'reasoning', 'text': '过程'}, {'type': 'text', 'text': '正文'}]}
        data = {'info': {'id': 's', 'directory': directory}, 'messages': [user, reply]}
        def answer():
            return inbox.confirmed_reply(data, 's', directory, '来信')
        self.assertEqual(answer(), '正文')
        reply['info']['parentID'] = 'other-turn'
        self.assertEqual(answer(), '')
        reply['info']['parentID'] = 'user1'
        reply['info']['error'] = {'name': 'failed'}
        self.assertEqual(answer(), '')
        del reply['info']['error']
        reply['parts'][1]['synthetic'] = True
        self.assertEqual(answer(), '')
        data['info']['id'] = 'other-session'
        with self.assertRaises(inbox.InboxError):
            answer()

    def test_long_export_recovers_only_the_confirmed_response(self):
        provider = self.directory / 'provider'
        provider.write_text("""#!/usr/bin/python3
import sys, stat, os, json
info = {'id': sys.argv[2], 'directory': os.getcwd()}
user = {'info': {'role': 'user', 'id': 'origin'}, 'parts': [{'type': 'text', 'text': 'request'}]}
reply = {'info': {'role': 'assistant', 'parentID': 'origin', 'finish': 'stop'}, 'parts': [
    {'type': 'reasoning', 'text': 'x' * 160000}, {'type': 'text', 'text': 'confirmed answer'}]}
payload = json.dumps({'info': info, 'messages': [user, reply]})
sys.stdout.write(payload if stat.S_ISREG(os.fstat(1).st_mode) else payload[:65536])
""")
        provider.chmod(0o700)
        self.worker.config['provider'] = str(provider)
        self.worker.state.update(session='session', pending={'prompt': 'request'})
        self.assertEqual(self.worker.read_reply(), 'confirmed answer')

    def test_denied_tool_returns_an_explained_outcome_for_its_own_turn(self):
        directory = str(self.directory)
        user = {'info': {'role': 'user', 'id': 'u'}, 'parts': [{'type': 'text', 'text': 'request'}]}
        step = {'info': {'role': 'assistant', 'parentID': 'u', 'finish': 'tool-calls'},
                'parts': [{'type': 'tool', 'state': {'status': 'error',
                           'error': 'The user rejected permission to use this specific tool call.'}}]}
        data = {'info': {'id': 's', 'directory': directory}, 'messages': [user, step]}
        def answer():
            return inbox.confirmed_reply(data, 's', directory, 'request')
        self.assertIn('未获授权', answer())
        step['info']['parentID'] = 'elsewhere'
        self.assertEqual(answer(), '')
        step['info']['parentID'] = 'u'
        data['messages'].append({'info': {'role': 'assistant', 'parentID': 'u', 'finish': 'stop'},
                                 'parts': [{'type': 'text', 'text': 'final answer'}]})
        self.assertEqual(answer(), 'final answer')

    def test_busy_model_keeps_listening_without_dispatching_a_second_message(self):
        client = object.__new__(inbox.ACP)
        client.serial = 0
        client.events = Mock()
        client.write = Mock()
        client.events.get.side_effect = [{'method': 'session/update'}, {'id': 1, 'result': {'stopReason': 'end_turn'}}]
        self.worker.agent = Mock(return_value=self.page)
        with patch.object(inbox.time, 'monotonic', side_effect=range(0, 100, 2)):
            turn = client.call('session/prompt', {}, self.worker.listen_while_busy)
        self.assertEqual(turn['stopReason'], 'end_turn')
        self.worker.agent.assert_called_with('listen', '--room', 'dm', '--after', '12', '--wait', '0')
        self.assertEqual(self.worker.state['cursor'], 12)
        self.assertNotIn('pending', self.worker.state)

    def test_busy_worker_distinguishes_revocation_from_temporary_transport_loss(self):
        self.worker.config.update(kteam='kteam', connectionFile='fixture')
        for code in ('agent_link_revoked', 'agent_room_forbidden', 'agent_authentication_required',
                     'agent_candidate_changed', 'agent_invite_expired'):
            with patch.object(inbox.subprocess, 'run',
                              return_value=Mock(returncode=1, stderr=json.dumps({'code': code}).encode())):
                with self.assertRaisesRegex(inbox.InboxError, 'waiting_for_binding'):
                    self.worker.listen_while_busy()
        with patch.object(inbox.subprocess, 'run',
                          return_value=Mock(returncode=1, stderr=b'{"code":"host_unavailable"}')):
            self.worker.listen_while_busy()

    def primary_worker(self):
        self.config.update(desktopSession='original', desktopKeyHash='unused-in-local-test')
        (self.directory / 'config.json').write_text(json.dumps(self.config))
        return inbox.Inbox(self.directory)

    def test_desktop_works_without_cli_or_login_and_keeps_one_receipt(self):
        worker = self.primary_worker()  # No CLI executable, profile, or login.
        worker.poll = Mock(side_effect=StopIteration)
        with patch.object(inbox.subprocess, 'run', side_effect=AssertionError('CLI was invoked')):
            with self.assertRaises(StopIteration):
                worker.serve()
        routes = worker.primary
        self.assertIsNone(routes.route(self.item, now=100)['owner'])
        self.assertIsNone(routes.claim('denied', lambda *_: False))
        self.assertEqual(routes.claim('desktop-invocation', lambda *_: True)['body'], self.item['text'])
        self.assertIsNone(routes.claim('other-invocation', lambda *_: True))
        self.assertEqual(routes.route(self.item, now=9999)['owner'], 'desktop')
        restarted = self.primary_worker()
        restarted.reopen_routes()
        self.assertEqual(restarted.primary.route(self.item)['owner'], 'desktop')
        self.assertIsNone(routes.submit('new', '原任务答复'))
        restarted.open_session = Mock(side_effect=AssertionError('CLI was invoked'))
        restarted.agent = Mock(return_value={'ok': True, 'messageId': 'receipt'})
        restarted.route_item(self.item)
        self.assertEqual(routes.submit('new', '原任务答复'), 'receipt')
        with self.assertRaises(ValueError):
            routes.submit('new', '改过的正文')
        self.assertEqual(restarted.state['lastDelivery']['owner'], 'desktop')
        self.assertEqual(restarted.state['cursor'], 13)

    def test_reply_and_wait_persists_reply_and_returns_only_the_next_origin(self):
        import build_primary
        routes = self.primary_worker().primary
        self.config.update(desktopKeyHash=hashlib.sha256(b'fixture').hexdigest(),
                           desktopExecutable='desktop', kteam='kteam', connectionFile='fixture')
        (self.directory / 'config.json').write_text(json.dumps(self.config))
        routes.route(self.item)
        routes.claim('initial', lambda *_: True)
        following = dict(self.item, messageId='following', roomSequence=14, text='下一条')
        routes.route(following)
        request = dict(action='reply_and_wait', key='fixture', session='original', link='approved',
                       origin='new', answer='最终答复', invocation='second')
        def authorize(*args, **kwargs):
            self.assertEqual(routes.route(self.item)['answer'], request['answer'])
            return Mock(returncode=0, stdout=json.dumps(dict(
                connection=dict(id='approved', botId='worker', roomId='dm'), roomId='dm', paused=False,
                requests=[dict(messageId='following', answered=False)])))
        with patch.object(build_primary, 'desktop_parent', return_value=True), \
                patch.object(build_primary.subprocess, 'run', side_effect=authorize), \
                patch.object(build_primary.time, 'sleep', side_effect=AssertionError('next request was ready')):
            for attempt in range(2):
                self.assertEqual(build_primary.tool(self.directory, request),
                                 dict(origin='following', body='下一条', roomId='dm'))
        self.assertIsNone(routes.claim('another-wait', lambda *_: True))
        routes.finish('new', 'only-receipt')
        self.assertEqual(routes.submit('new', request['answer']), 'only-receipt')

    def test_desktop_wait_only_claims_direct_but_can_finish_a_legacy_group_answer(self):
        import build_primary
        self.primary_worker()
        self.config.update(desktopKeyHash=hashlib.sha256(b'fixture').hexdigest(),
                           desktopExecutable='desktop', kteam='kteam', connectionFile='fixture')
        (self.directory / 'config.json').write_text(json.dumps(self.config))
        direct = inbox.Inbox(self.directory)
        direct.state.update(session='ses_legacy')
        direct.save()
        group = inbox.Inbox(self.directory, group='room-group')
        self.assertNotIn('session', group.state)
        item = dict(self.item, messageId='group-origin')
        group.primary.route(item)
        group.primary.claim('old-desktop-invocation', lambda *_: True)
        later = dict(item, messageId='group-next', roomSequence=14)
        group.primary.route(later)
        direct.primary.route(self.item)
        seen = []

        def authorize(command, **_):
            seen.append(command[command.index('--room') + 1])
            return Mock(returncode=0, stdout=json.dumps(self.page))
        request = dict(action='wait', key='fixture', session='original', link='approved', invocation='new-waiter')
        with patch.object(build_primary, 'desktop_parent', return_value=True), \
                patch.object(build_primary.subprocess, 'run', side_effect=authorize):
            self.assertEqual(build_primary.tool(self.directory, request),
                             dict(origin='new', body=self.item['text'], roomId='dm'))
            reply = dict(request, action='reply', origin='group-origin', answer='旧群答复')
            self.assertTrue(build_primary.tool(self.directory, reply)['accepted'])
            with self.assertRaisesRegex(ValueError, 'different_owner'):
                build_primary.tool(self.directory, {**reply, 'origin': 'group-next'})
        self.assertEqual(seen, ['dm'])
        group.agent = Mock(return_value={'ok': True, 'messageId': 'group-receipt'})
        group.route_item(item)
        self.assertEqual(group.agent.call_args.args[:5], ('reply', '--room', 'room-group', '--origin', 'group-origin'))
        group.handle = Mock()
        group.route_item(later)
        group.handle.assert_called_once_with(later)
        self.assertEqual(group.primary.route(later)['owner'], 'cli')

    def test_group_allocates_a_new_room_session_after_recovering_the_old_target(self):
        direct = self.primary_worker()
        direct.state.update(session='ses_Shared')
        direct.save()
        group = inbox.Inbox(self.directory, group='room-group')
        group.config['provider'] = '/usr/bin/true'
        group.state.update(session='ses_Shared', pending=dict(prompt='old request', dispatched=True))
        group.export = Mock(return_value={'info': {'directory': str(self.directory.resolve()), 'id': 'ses_Shared'},
                                         'messages': []})
        self.assertEqual(group.read_reply(), '')
        self.assertEqual(group.state['pending']['target']['session'], 'ses_Shared')
        self.assertEqual(group.state['pending']['target']['room'], 'room-group')
        group.state.pop('pending')
        other = inbox.Inbox(self.directory, group='room-other')
        other.state.update(session='ses_Other', sessionRoom='room-other')
        other.save()
        client = Mock()
        capability = {'agentCapabilities': {'loadSession': True}}
        client.call.side_effect = [capability, {'sessionId': 'ses_Other'}]
        with patch.object(group, 'check_login'), patch.object(inbox, 'ACP', return_value=client):
            with self.assertRaisesRegex(inbox.InboxError, 'session_room_conflict'):
                group.open_session()
            client.call.side_effect = [capability, {'sessionId': 'ses_Group'}, capability, {}]
            self.assertIs(group.open_session(), client)
            self.assertEqual(group.state['sessionRoom'], 'room-group')
            self.assertEqual(group.state['session'], 'ses_Group')
            self.assertIs(group.open_session(), client)
        self.assertEqual(client.call.call_args.args[0], 'session/load')
        self.assertEqual(client.call.call_args.args[1]['sessionId'], 'ses_Group')

    def test_original_desktop_turn_is_journaled_before_launch_and_recovered_by_its_export(self):
        worker = self.primary_worker()
        bundled = self.directory / 'bundled-provider'
        bundled.touch(mode=0o700)
        worker.config['desktopProvider'] = str(bundled)
        worker.config['provider'] = '/usr/bin/false'
        worker.state['session'] = 'ses_Previous'
        worker.agent = Mock(return_value=self.page)
        worker.check_login = Mock()
        workspace = str(self.directory.resolve())
        target_info = {'id': 'original', 'directory': workspace}
        worker.export = Mock(return_value={'info': target_info, 'messages': []})
        proc = Mock()
        proc.poll.return_value = 0
        proc.stdout = iter((b'{"kind":"end_turn"}',))

        def launch(args, **_):
            self.assertEqual(args[:9], [str(bundled), 'run', '--session', 'original', '--dir', workspace,
                                       '--no-interactive', '--format', 'jsonl'])
            pending = json.loads(worker.state_path.read_text())['pending']
            self.assertEqual(pending['target']['session'], 'original')
            self.assertTrue(pending['dispatched'])
            self.assertIn('来信编号：new', Path(args[-1]).read_text())
            self.assertEqual(Path(args[-1]).stat().st_mode & 0o777, 0o600)
            return proc

        worker.primary.route(self.item, now=1)
        with patch.object(inbox.subprocess, 'Popen', side_effect=launch) as execute:
            with self.assertRaisesRegex(inbox.InboxError, 'waiting_for_confirmed_result'):
                worker.route_item(self.item)
            execute.assert_called_once()
        pending = worker.state['pending']
        worker.export.return_value = {'info': target_info, 'messages': [
            {'info': {'role': 'user', 'id': 'expected'}, 'parts': [{'type': 'text', 'text': pending['prompt']}]},
            {'info': {'role': 'assistant', 'parentID': 'different', 'finish': 'stop'},
             'parts': [{'type': 'text', 'text': '其他回合'}]},
            {'info': {'role': 'assistant', 'parentID': 'expected', 'finish': 'stop'},
             'parts': [{'type': 'text', 'text': '唯一答复'}]},
        ]}
        bundled.unlink()
        worker.agent = Mock(return_value={'ok': True, 'messageId': 'one-receipt'})
        with patch.object(inbox.subprocess, 'Popen', side_effect=AssertionError('already dispatched')):
            worker.route_item(self.item)
        self.assertEqual(worker.state['cursor'], 13)
        self.assertEqual(worker.state['lastDelivery']['receipt'], 'one-receipt')
        self.assertEqual(worker.state['session'], 'ses_Previous')

    def test_original_desktop_busy_or_paused_does_not_dispatch(self):
        worker = self.primary_worker()
        worker.config['desktopProvider'] = '/usr/bin/true'
        worker.check_login = Mock()
        info = {'id': 'original', 'directory': str(self.directory.resolve())}
        worker.export = Mock(return_value={'info': info, 'messages': [{'info': {'role': 'user', 'id': 'manual'}}]})
        with patch.object(inbox.subprocess, 'Popen', side_effect=AssertionError('cannot dispatch')):
            with self.assertRaisesRegex(inbox.InboxError, 'desktop_session_busy'):
                worker.handle(self.item)
            worker.export.return_value = {'info': info, 'messages': []}
            worker.agent = Mock(return_value={**self.page, 'paused': True})
            with self.assertRaisesRegex(inbox.InboxError, 'paused'):
                worker.handle(self.item)
        self.assertFalse(worker.state['pending'].get('dispatched', False))

    def test_late_desktop_loses_atomic_race_but_wins_next_message(self):
        routes = self.primary_worker().primary
        routes.route(self.item, now=10)
        entered, release = threading.Event(), threading.Event()
        def delayed_authorization(*_):
            entered.set()
            return release.wait(4)
        taken = []
        thread = threading.Thread(target=lambda: taken.append(routes.claim('late', delayed_authorization)))
        thread.start()
        try:
            self.assertTrue(entered.wait(4))
            self.assertIsNone(routes.route(self.item, now=29)['owner'])
            self.assertEqual(routes.route(self.item, now=30)['owner'], 'cli')
        finally:
            release.set()
            thread.join(5)
        self.assertEqual(taken, [None])
        with self.assertRaises(ValueError):
            routes.submit('new', 'late answer')
        routes.finish('new', 'cli-receipt')
        following = dict(self.item, messageId='following', roomSequence=14)
        self.assertIsNone(routes.route(following)['owner'])
        self.assertEqual(routes.claim('restored', lambda *_: True)['origin'], 'following')

    def test_renew_grace_only_for_unclaimed_or_undispatched(self):
        worker = self.primary_worker()
        routes = worker.primary
        routes.route(self.item, now=1)
        self.assertEqual(routes.route(self.item, now=40)['owner'], 'cli')
        worker.reopen_routes()
        self.assertIsNone(routes.route(self.item)['owner'])
        routes.route(self.item, now=10**12)
        worker.state['pending'] = {'dispatched': True, 'origin': 'new'}
        worker.reopen_routes()
        self.assertEqual(routes.route(self.item)['owner'], 'cli')
        self.assertIsNone(routes.claim('reconnected', lambda *_: True))

    def test_unavailable_fallback_releases_reservation_and_unconfigured_never_dispatches(self):
        with self.assertRaisesRegex(inbox.InboxError, 'desktop_binding_required'):
            self.worker.serve()
        worker = self.primary_worker()
        worker.primary.route(self.item, now=1)
        with self.assertRaisesRegex(inbox.InboxError, 'fallback_unavailable'):
            worker.route_item(self.item)
        self.assertIsNone(worker.primary.route(self.item)['owner'])
        self.assertEqual(worker.primary.claim('returned', lambda *_: True)['origin'], 'new')

    def test_binding_keeps_legacy_provider_when_bundled_executable_or_profile_is_missing(self):
        workspace = str(self.directory.resolve())
        link = 'invite-' + 'a' * 32
        binding = self.directory / 'config.json'
        resources = self.directory / 'kteam' / 'Resources'
        kteam = resources / 'bin' / 'kteam'
        kteam.parent.mkdir(parents=True)
        schema = resources / 'app.asar.unpacked' / 'node_modules' / 'zod' / 'index.js'
        schema.parent.mkdir(parents=True)
        schema.touch()
        connection = dict(status='connected', id=link, roomId='dm', botId='worker', driver='lingee',
                          candidate=dict(workspace=workspace))
        kteam.write_text(f'#!/usr/bin/python3\nprint({json.dumps(dict(connection=connection))!r})\n')
        kteam.chmod(0o700)
        app = self.directory / 'Build.app'
        host = app / 'Contents' / 'MacOS' / 'Build'
        host.parent.mkdir(parents=True)
        host.touch()
        (app / 'Contents' / 'Info.plist').write_bytes(plistlib.dumps(dict(CFBundleExecutable='Build')))
        bundled = app / 'Contents' / 'Resources' / 'bin' / 'lingeebuild'
        legacy = '/usr/bin/true'
        config = dict(self.config, link=link, kteam=str(kteam), connectionFile='fixture', desktopApp=str(app),
                      provider=legacy, desktopProvider=str(bundled))
        configure = ['/usr/bin/python3', '-B', str(source.with_name('configure-build-primary.py')),
                     str(self.directory), 'ses_Original']

        binding.write_text(json.dumps(config))
        subprocess.run(configure, check=True, capture_output=True, timeout=20)
        configured = json.loads(binding.read_text())
        self.assertEqual(configured['desktopSession'], 'ses_Original')
        self.assertEqual(configured['provider'], legacy)
        self.assertEqual(configured['buildDir'], config['buildDir'])
        self.assertNotIn('desktopProvider', configured)

        bundled.parent.mkdir(parents=True)
        bundled.touch(mode=0o700)
        subprocess.run(configure, check=True, capture_output=True, timeout=20)
        configured = json.loads(binding.read_text())
        self.assertEqual(configured['desktopProvider'], str(bundled.resolve()))
        configured.pop('buildDir')
        binding.write_text(json.dumps(configured))
        subprocess.run(configure, check=True, capture_output=True, timeout=20)
        configured = json.loads(binding.read_text())
        self.assertNotIn('desktopProvider', configured)
        self.assertEqual(configured['provider'], legacy)

    def test_disappeared_bundled_cli_routes_fresh_message_to_previous_session(self):
        worker = self.primary_worker()
        worker.config.update(provider='/usr/bin/true', desktopProvider=str(self.directory / 'removed'))
        worker.state['session'] = 'ses_Previous'
        worker.agent = Mock(side_effect=[self.page, {'ok': True, 'messageId': 'legacy-receipt'}])
        worker.read_reply = Mock(return_value='旧会话的答复')
        client = Mock()
        client.call.side_effect = [{'agentCapabilities': {'loadSession': True}}, {}, {'stopReason': 'end_turn'}]
        worker.primary.route(self.item, now=1)
        with patch.object(inbox, 'ACP', return_value=client):
            worker.route_item(self.item)
        self.assertEqual([call.args[0] for call in client.call.call_args_list],
                         ['initialize', 'session/load', 'session/prompt'])
        self.assertEqual(client.call.call_args.args[1]['sessionId'], 'ses_Previous')
        self.assertEqual(worker.state['lastDelivery']['receipt'], 'legacy-receipt')

    def test_wait_rejects_a_different_desktop_session_or_pairing(self):
        import build_primary
        self.primary_worker()
        request = {'action': 'wait', 'session': 'other-session', 'link': 'approved', 'key': 'untrusted'}
        with self.assertRaisesRegex(ValueError, 'binding_changed'):
            build_primary.tool(self.directory, request)
        request.update(session='original', link='other-link')
        with self.assertRaisesRegex(ValueError, 'binding_changed'):
            build_primary.tool(self.directory, request)

    def test_only_the_desktop_process_tree_can_use_the_bound_project_tool(self):
        import build_primary
        from subprocess import CompletedProcess
        terminal = self.directory / 'native'
        terminal.touch()
        def ps(result):
            return CompletedProcess([], 0, stdout=result)
        with patch.object(build_primary.subprocess, 'run', side_effect=[ps('42 /native/backend'), ps('1 '+str(terminal))]):
            self.assertTrue(build_primary.desktop_parent(81, terminal))
        with patch.object(build_primary.subprocess, 'run', return_value=ps('1 /independent/cli')):
            self.assertFalse(build_primary.desktop_parent(81, terminal))


if __name__ == '__main__':
    unittest.main()
