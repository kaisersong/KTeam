import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch


source = Path(__file__).resolve().parents[2] / 'desktop/skills/kteam-collaboration/build-inbox.py'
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
        self.worker.handle = Mock()
        self.page['paused'] = True
        with patch.object(inbox.time, 'sleep'):
            self.worker.poll()
        self.worker.handle.assert_not_called()
        self.page['paused'] = False
        self.item['roomSequence'] = 12
        self.worker.poll()
        self.worker.handle.assert_not_called()
        self.item['roomSequence'] = 13
        self.page['roomId'] = 'different-room'
        with self.assertRaises(inbox.InboxError):
            self.worker.poll()
        self.worker.handle.assert_not_called()
        self.page['roomId'] = 'dm'
        self.worker.poll()
        self.worker.handle.assert_called_once_with(self.item)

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


if __name__ == '__main__':
    unittest.main()
