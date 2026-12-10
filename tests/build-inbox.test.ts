import {execFileSync} from 'node:child_process';
import {test} from 'node:test';
import {resolve} from 'node:path';

test('macOS Build inbox preserves the DM boundary and recovers without rerunning an uncertain turn', {
  skip: process.platform !== 'darwin',
}, () => {
  execFileSync('/usr/bin/python3', ['-B', resolve('tests/fixtures/build-inbox-regression.py')], {stdio: 'pipe'});
});
