import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

test('macOS point selection isolates chat bubbles and spreadsheet cells and recognizes text locally',
  {skip:process.platform!=='darwin'},()=>{
    const root=fileURLToPath(new URL('../..',import.meta.url));
    const dir=mkdtempSync(join(tmpdir(),'kteam-selection-'));
    try{
      const sources=['Selection','MessageSelection','CanvasSelection','LocalRecognition']
        .map(name=>join(root,'desktop','point-ask',name+'.swift'));
      const executable=join(dir,'probe');
      const arch=process.arch==='arm64'?'arm64':'x86_64';
      execFileSync('xcrun',['--sdk','macosx','swiftc','-swift-version','5','-target',arch+'-apple-macos12.0',...sources,
        join(root,'tests','fixtures','point-selection','main.swift'),'-o',executable],{timeout:120000});
      assert.equal(execFileSync(executable,[],{timeout:60000,encoding:'utf8'}).trim(),'passed');
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
