const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {runInNewContext}=require('node:vm');
const Review=require('../connectors/kb-review.cjs'), Sheet=require('../connectors/kb-sheet.cjs');
const Catalog=require('../connectors/kb-source.cjs'), Host=require('../connectors/kb-host.cjs');
const Weekly=require('../connectors/kb-weekly.cjs');
const Index=runInNewContext(readFileSync(join(__dirname,'../apps-script/KBIndex.gs'),'utf8')+'\nKBIndex');
const modules={Review,Sheet,Catalog,Index};

function scenario() {
  const headers=Array.from({length:16},(_,n)=>'Column '+n);
  const cfg={privateId:'privateBook',privateTitle:'Synthetic review',owner:'reviewer@example.invalid',
    site:'sample.atlassian.net', space:'LAB',week:'2031-01-06',firstRow:2,sheetId:771,
    source:{label:'Draft',spreadsheetId:'privateBook',sheetId:770},
    draft:{title:'Synthetic draft',sheetId:770,count:1,headers},
    evidence:[{key:'LAB-1',problem:'Worker Profile Management',solution:'More in VNDLY'}]};
  let saved,writeCount=0,version=1,shared=false,loseReply=false;
  const base='https://sample.atlassian.net/browse/LAB-1?focusedCommentId=';
  const col=['LAB-1','2031-01-07','','Navigation','Open the assigned tile.',base+1,base+2,'Yes','','','1','1','Employee','No','',''];
  const fake=[headers,col].map((r,i)=>({values:r.map((v,k)=>({userEnteredValue:{stringValue:v},
    ...(i&&[5,6].includes(k)?{hyperlink:v}:{})}))}));
  const draft={title:cfg.draft.title,sheetId:770,gridProperties:{rowCount:4,columnCount:16,frozenRowCount:1}};
  const io={
    permissions:async id=>({id,shared,permissions:[{type:'user',role:'owner',emailAddress:cfg.owner}]}),
    metadata:async id=>({spreadsheetId:id,properties:{title:cfg.privateTitle},modified_time:String(version),
      sheets:[{properties:draft},...(saved?[{properties:saved.props}]:[])]}),
    cells:async args=>{
      assert.equal(args.spreadsheet_id,cfg.privateId);
      const first=args.ranges[0].includes('Synthetic draft');
      return {sheets:[{properties:first?draft:saved.props,data:[{rowData:first?fake:saved.rows}]}]};
    },
    search:async args=>{
      assert.doesNotMatch(JSON.stringify(args),/LAB-1|tile|Navigation/);
      return {totalSize:1,hasMore:false,results:[{id:'1',title:'VNDLY help',spaceKey:'LAB'}]};
    },
    readPage:async args=>{
      assert.equal(args.contentId,'1');
      return {id:'1',status:'current',title:'VNDLY help',body:{value:'Okta VNDLY tile, then More and Worker Profile Management.'}};
    },
    write:async ({spreadsheet_id,requests})=>{
      assert.equal(spreadsheet_id,'privateBook');
      assert.doesNotMatch(JSON.stringify(requests),/LAB-1|focusedCommentId|Open the assigned tile/);
      assert.equal(requests[0].addSheet.properties.title,'KB review 2031-01-06');
      saved={props:requests[0].addSheet.properties,rows:requests[1].updateCells.rows};
      writeCount++;version++;
      if(loseReply)throw Error('Unknown outcome');
    }
  };
  return {cfg,io,run:async()=>Weekly.run(cfg,Host.connect(cfg,io),modules),writes:()=>writeCount,
    share:()=>{shared=true;},edit:()=>{version++;},lost:()=>{loseReply=true;},fake,tab:()=>saved};
}

test('run against a verified draft and preserve work on retries',async()=>{
  const s=scenario();
  s.lost();
  const first=await s.run();
  assert.equal(first.counts.Covered,1);
  assert.equal(first.status,'verified');
  assert.equal((await s.run()).status,'unchanged');
  assert.equal(s.writes(),1);
  s.tab().rows[3].values[6].userEnteredValue.stringValue='Reviewer note';
  await assert.rejects(s.run());
  assert.equal(s.writes(),1);
});
test('fail closed on sharing changes, stale drafts, wrong evidence and source mismatches',async()=>{
  for(const change of [
    s=>s.share(),s=>{s.cfg.source.spreadsheetId='wrong';},
    s=>{s.cfg.evidence[0].key='LAB-2';},s=>{s.cfg.evidence[0].signals={fake:true};},
    s=>{s.fake[1].values[3].userEnteredValue={formulaValue:'=1'};},
    s=>{s.fake[1].values[6].hyperlink='https://wrong.invalid';},
    s=>{s.fake[1].values[3].dataValidation={};},
    s=>{const read=s.io.readPage;s.io.readPage=a=>{s.edit();return read(a);};},
    s=>{const read=s.io.readPage;s.io.readPage=a=>{s.share();return read(a);};}
  ]){
    const s=scenario();change(s);await assert.rejects(s.run());assert.equal(s.writes(),0);
  }
});
test('an update with a damaged link fails verification and is never automatically repeated',async()=>{
  const s=scenario(),write=s.io.write;
  s.io.write=async args=>{await write(args);s.tab().rows[3].values[5].hyperlink='https://other.invalid';};
  await assert.rejects(s.run());
  await assert.rejects(s.run());
  assert.equal(s.writes(),1);
});
test('unavailable KB does not write even if the draft is valid',async()=>{
  const s=scenario();
  s.io.readPage=async()=>{throw Error('unknown');};
  await assert.rejects(s.run());
  assert.equal(s.writes(),0);
});
