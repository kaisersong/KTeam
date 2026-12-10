import hashlib
import importlib.util
import json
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

    def test_joined_group_claims_in_the_desktop_and_replies_to_the_group_origin(self):
        import build_primary
        worker = self.primary_worker()
        self.config.update(desktopKeyHash=hashlib.sha256(b'fixture').hexdigest(),
                           desktopExecutable='desktop', kteam='kteam', connectionFile='fixture')
        (self.directory / 'config.json').write_text(json.dumps(self.config))
        worker.agent = Mock(return_value={'rooms': [
            {'roomId': 'dm', 'kind': 'direct'},
            {'roomId': 'room-group', 'kind': 'group'},
            {'roomId': '../bad', 'kind': 'group'},
        ]})
        groups = worker.refresh_groups({})
        self.assertEqual(list(groups), ['room-group'])
        group = groups['room-group']
        item = dict(self.item, messageId='group-origin')
        page = dict(self.page, roomId='room-group', requests=[item], messages=[item])
        group.agent = Mock(return_value=page)
        group.open_session = Mock(side_effect=AssertionError('CLI fallback ran'))
        worker.primary.route(self.item)
        with patch.object(inbox.time, 'sleep'):
            group.poll("0")
        request = dict(action='wait', key='fixture', session='original', link='approved', invocation='group')

        def authorize(command, **_):
            room = command[command.index('--room') + 1]
            requests = [] if room == 'dm' else [item]
            return Mock(returncode=0, stdout=json.dumps(dict(page, roomId=room, requests=requests)))
        with patch.object(build_primary, 'desktop_parent', return_value=True), \
                patch.object(build_primary.subprocess, 'run', side_effect=authorize):
            self.assertEqual(build_primary.tool(self.directory, request),
                             dict(origin='group-origin', body=item['text'], roomId='room-group'))
            reply = dict(request, action='reply', origin='group-origin', answer='群答复')
            self.assertTrue(build_primary.tool(self.directory, reply)['accepted'])
        group.agent = Mock(return_value={'ok': True, 'messageId': 'group-receipt'})
        group.route_item(item)
        self.assertEqual(group.agent.call_args.args[:5], ('reply', '--room', 'room-group', '--origin', 'group-origin'))
        self.assertEqual(group.state['cursor'], 13)
        self.assertEqual(worker.state['cursor'], 12)
        self.assertIsNone(worker.primary.route(self.item)['receipt'])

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
