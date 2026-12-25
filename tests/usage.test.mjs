import test from 'node:test';
import assert from 'node:assert/strict';
import {quota, fromCodex, fromAgy} from '../plugins/codex-token-pill/skills/token-pill/ui/data.mjs';
import {validCodexPage} from '../plugins/codex-token-pill/skills/token-pill/ui/bridge.mjs';
import {aggregate,readAgy} from '../sidecars/token-pill/usage.mjs';

test('Codex only accepts the native application page',()=>{
  assert(validCodexPage('app://-/index.html?windowId=7#/local/123'));
  for(const url of ['https://example.com/','app://-/settings','app://other/index.html','about:blank','app://-/webview/index.html'])assert(!validCodexPage(url));
});
test('quota uses the lower remaining fraction and clamps the final face',()=>{
  const q=quota('demo',[{minutes:300,left:.88},{minutes:10080,left:.3}]);
  assert.equal(q.level,7);assert.equal(q.left,.3);
  assert.equal(quota('full',[{left:1}]).level,0);
  assert.equal(quota('empty',[{left:-.01}]).level,9);
});
test('Codex expired and absent limits never become 100% available',()=>{
  const report={quotas:[{minutes:300,usedPercent:11,reset:500},{minutes:10080,usedPercent:32,reset:600}]};
  const {groups}=fromCodex({report},510000);
  assert.equal(groups.length,1);assert.deepEqual(groups[0].buckets,[{minutes:10080,left:.68,reset:600000}]);
  assert.equal(fromCodex({report},610000).groups.length,0);
  assert.equal(fromCodex({report:{}}).groups.length,0);
});
test('Gemini and Claude have separate limits',()=>{
  const d=fromAgy({quotaSummary:{gemini:{fiveHour:{remainingFraction:.92},weekly:{remainingFraction:.75}},
    claude:{weekly:{remainingFraction:.21}}}});
  assert.deepEqual(d.groups.map(x=>[x.label,x.left]),[['Gemini',.75],['Claude',.21]]);
});
test('AGY keeps the input and output subsets disjoint',()=>{
  const base={executionId:'turn1',chatModel:{usage:{inputTokens:20,cacheReadTokens:39,cacheWriteTokens:1,outputTokens:8,thinkingOutputTokens:3},timeToFirstToken:'1.234s',modelDisplayName:'Gemini'}};
  const d=aggregate([base,base,{...base,executionId:'turn2'}]);
  assert.equal(d.total.total,204);assert.equal(d.total.input,180);assert.equal(d.total.cached,117);
  assert.equal(d.turns.length,2);assert.equal(d.turns[0].calls,2);assert.equal(d.turns[0].ttft,1234);
  assert.equal(d.used,60);assert.equal(d.limit,null);
});
test('AGY metadata pagination and quota parsing use only the local service',async()=>{
  const previous=globalThis.fetch;
  const offsets=[];
  process.env.ANTIGRAVITY_LS_ADDRESS='127.0.0.1:31234';
  process.env.ANTIGRAVITY_CSRF_TOKEN='test-fixture';
  try{
    globalThis.fetch=async(url,options)=>{
      assert(url.startsWith('http://127.0.0.1:31234/'));
      assert.equal(options.redirect,'error');
      const reply=x=>({ok:true,json:async()=>x});
      if(url.endsWith('RetrieveUserQuotaSummary'))return reply({response:{groups:[{displayName:'Gemini',buckets:[
        {window:'5h',remainingFraction:.5},{window:'weekly',remainingFraction:.8}]}]}});
      const {generatorMetadataOffset:i,includeMessages}=JSON.parse(options.body);
      assert.equal(includeMessages,false);offsets.push(i);
      return reply({numTotalGeneratorMetadata:2,generatorMetadata:[{executionId:'a',chatModel:{usage:{inputTokens:10,outputTokens:5}}}]});
    };
    const d=fromAgy(await readAgy({id:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',force:true}));
    assert.deepEqual(offsets,[0,1]);assert.equal(d.total.total,30);
    assert.equal(d.groups[0].left,.5);assert.equal(d.groups[0].buckets.length,2);
  }finally{globalThis.fetch=previous}
});
