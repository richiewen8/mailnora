// SPDX-License-Identifier: AGPL-3.0-only
// node --test tests/message-details.mjs (Node 24+)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';
import {inspectMessage} from '../src/pages/messageTrace.ts';

const host='mail.example.org';
const trace=(s,from='a@example.org')=>inspectMessage(s,host,from,'b@example.org');
const received='Received: from relay.example.net\r\n by mail.example.org (Mailnora SMTP) with ESMTPS id abc; Wed, 30 Dec 2026 05:26:45 +0000\r\n';
const result='Authentication-Results: mail.example.org;\r\n dkim=pass header.d=example.org; spf=softfail; dmarc=fail';
test('external and folded results',()=>{
 const m=trace(received+result,'a@example.net');
 assert.equal(m.sameDomain,false);
 assert.deepEqual([...m.results],[['dkim',['pass']],['spf',['softfail']],['dmarc',['fail']]]);
});
test('internal dual signatures do not imply verification',()=>{
 const m=trace('DKIM-Signature: v=1; d=example.org;\r\n s=one; a=rsa-sha256\r\nDKIM-Signature: d=example.org; s=two; a=ed25519-sha256');
 assert.equal(m.signatures.length,2);
 assert.match(m.signatures[0],/one/);
 assert.equal(m.sameDomain,true);
 assert.equal(m.results.size,0);
});
test('unknown, mismatched, forwarded, duplicate or body claims are not accepted',()=>{
 for(const input of [result,received+result.replace(host,'fake.test'),received+received+result,received+result+'\r\n'+result,received+'\r\n'+result])assert.equal(trace(input).results.size,0);
 assert.equal(trace('','').sameDomain,undefined);
});
test('original requires matching Email/get id, uses account scope, does not change bytes',async()=>{
 const {outputText}=ts.transpileModule(fs.readFileSync(new URL('../src/pages/workspaceApi.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
 const exports={};
 let list=[],downloads=0;
 const signal=new AbortController().signal;
 const bytes=new Uint8Array([0,255,13,10]);
 const mocks={jmapCall:async(method,args)=>{
  assert.equal(method,'Email/get');assert.equal(args.accountId,'own');assert.equal(args.ids[0],'msg');return {list};
 },apiFetch:(url,opt)=>{
  assert.equal(url,'/jmap/download/own/a%2Fb/message.eml?accept=application%2Foctet-stream');
  assert.equal(opt.signal,signal);assert.equal(opt.cache,'no-store');downloads++;return new Response(bytes);
 }};
 vm.runInNewContext(outputText,{exports,require:()=>mocks});
 const api=exports.mailbox('own');
 for(const records of [[],[{id:'other',blobId:'a/b'}],[{id:'msg',blobId:'..'}]]){
  list=records;await assert.rejects(api.original('msg',signal),/unavailable/);
 }
 assert.equal(downloads,0);
 list=[{id:'msg',blobId:'a/b'}];
 assert.deepEqual(new Uint8Array(await (await api.original('msg',signal)).arrayBuffer()),bytes);
 assert.equal(downloads,1);
});
