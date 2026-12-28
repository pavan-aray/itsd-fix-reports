"""Build the offline comparison with python -B -m benchmark.view."""
from hashlib import sha256
import json
from pathlib import Path

ROOT = Path(__file__).parent
METHODS = ("bm25", "cosine", "legacy", "bounded", "article", "hybrid")


def load_pinned(filename, digest):
    source = (ROOT / filename).read_text(encoding="utf-8")
    if sha256(source.encode()).hexdigest() != digest:
        raise ValueError(f"{filename} does not match the revised benchmark results.")
    return json.loads(source)


def join_questions(queries, details, titles):
    """Keep the question text and expected pages tied to the scored rankings."""
    questions = {q["id"]: q for q in queries}
    if (len(questions) != len(queries) or len(details) != len(queries)
            or {row["id"] for row in details} != questions.keys()):
        raise ValueError("Missing or duplicate benchmark questions.")
    rows = []
    for row in details:
        q = questions[row["id"]]
        if row["kind"] != q["kind"] or not q["relevant"] or not set(q["relevant"]) <= titles.keys():
            raise ValueError(f"Invalid question metadata for {q['id']}.")
        for method in METHODS:
            pages = row["rankings"][method]
            rank = next((i for i, p in enumerate(pages, 1) if p in q["relevant"]), None)
            if (len(pages) > 10 or len(set(pages)) != len(pages) or not set(pages) <= titles.keys()
                    or row["ranks"][method] != rank):
                raise ValueError(f"Invalid {method} ranking for {q['id']}.")
        rows.append({**q, "rankings": row["rankings"], "ranks": row["ranks"]})
    return rows


def build():
    results = json.loads((ROOT / "revised-results.json").read_text(encoding="utf-8"))
    fixtures = load_pinned("fixtures.json", results["fixture_sha256"])
    holdout = load_pinned("holdout.json", results["holdout_sha256"])
    reviews = json.loads((ROOT / "miss-review.json").read_text(encoding="utf-8"))
    titles = {p["id"]: p["title"] for p in fixtures["pages"]}
    sets = {key: join_questions(source["queries"], results["sets"][key]["details"], titles)
            for key, source in (("holdout", holdout), ("original", fixtures))}
    missed = {row["id"] for row in sets["original"] if row["ranks"]["legacy"] != 1}
    if reviews.keys() != missed or any(not isinstance(r, str) or not r.strip() for r in reviews.values()):
        raise ValueError("Each original hybrid first-place miss needs a review.")
    data = {
        "titles": titles,
        "sets": sets,
        "reviews": reviews,
        "model": results["model"],
        "chunks": results["chunks"],
        "k": results["rrf_k"],
    }
    payload = json.dumps(data, separators=(",", ":")).replace("<", r"\u003c")
    (ROOT / "comparison.html").write_text(HTML.replace("DATA_HERE", payload),
                                          encoding="utf-8", newline="\n")


HTML = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Article retrieval · Synthetic benchmark</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f4f6f3;color:#152e35;font:16px/1.48 system-ui,sans-serif}
main{max-width:1250px;margin:auto;padding:32px 4vw}
h1,h2,h3,p,ol{margin:0}
h1{font:normal clamp(2rem,4vw,3rem)/1.2 Georgia,serif;letter-spacing:-.035em;margin:4px 0 8px}
h2{font-size:1.15rem}h3{font-size:1rem}
small,label,details,#meta,#count,.rank{font-size:.87rem;color:#425962}
.eyebrow{font:bold .78rem/1.4 monospace;text-transform:uppercase;letter-spacing:.12em;color:#006457}
header{border-left:4px solid #00735f;padding-left:18px}
section,article{background:white;border:1px solid #d4dedc;border-radius:14px;padding:20px;margin-top:16px}
.flex,#sets,.controls,.browse{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.flex{justify-content:space-between}
#sets{margin:22px 0 14px}
label{display:grid;gap:4px;font-weight:600}
button,select{padding:8px 12px;background:white;border:1px solid #8b9f9e;border-radius:7px;color:inherit;font:inherit;cursor:pointer}
button:hover{background:#eaf6f1}button[aria-pressed=true]{color:#fff;background:#114b46;border-color:#114b46}
#sets button{font-size:.94rem;font-weight:650}
:focus-visible{outline:3px solid #306bbc;outline-offset:2px}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;margin:8px 0}
th,td{text-align:left;padding:7px 10px;border-bottom:1px solid #dce6e2}
th:first-child{width:31%}td{font-weight:650;width:23%}
thead,tfoot{font-size:.86rem;color:#425962}
tbody th:before,.column{border-top:4px solid var(--tone)}
tbody th:before{content:'';display:inline-block;width:15px;vertical-align:middle;margin-right:8px}
.bm25{--tone:#4c639a}.cosine{--tone:#68409e}.legacy{--tone:#aa5722}
.bounded{--tone:#985774}.article{--tone:#006784}.hybrid{--tone:#007562}
tbody .hybrid{background:#eef8f4}
.track{height:5px;background:#e1e8e6;border-radius:5px;margin-top:4px}
.track div{height:100%;border-radius:inherit;background:var(--tone)}
.gain{color:#006548}.loss{color:#9c2c20}
#changes{font-size:.94rem;font-weight:600;margin:12px 0 4px}
#question{font:1.43rem/1.36 Georgia,serif;margin:16px 0 8px}
#review{margin-top:14px;padding:10px 14px;background:#fff6de;color:#593210;border-left:3px solid #aa5722}
#reason{display:block;margin-top:3px}
#lists{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px;margin-top:18px}
.column{padding-top:9px;font-size:.91rem;overflow-wrap:anywhere}
ol{padding:0;list-style:none;margin-top:8px}
li{display:flex;padding:7px 4px;gap:6px;border-top:1px solid #e4eae8}
.num{flex:none;width:1.5em;text-align:center;color:#405561;font-variant-numeric:tabular-nums}
.hit{background:#dcf4e8;color:#0b5138;font-weight:650}
details{margin-top:12px;border-top:1px solid #dce6e2;padding-top:10px}
summary{font-weight:650;color:#114b46;cursor:pointer}details p{margin-top:6px}
@media(max-width:950px){#lists{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:680px){
  main{padding:20px 3vw}section,article{padding:12px}
  #sets button,.controls label{flex:1 1 42%}
  select,label{min-width:0;width:100%}select{padding:8px 5px}#pick{width:auto;flex:1}
  .browse{width:100%;gap:6px}th,td{font-size:.84rem;padding:7px 3px}
  tbody th:before{display:none}th:first-child{width:33%}#lists{grid-template-columns:1fr}
  td small{display:block;font-size:.76rem}
}
@media(max-width:380px){#sets button,.controls label{flex-basis:100%}}
</style></head>
<body><main>
<header><div class="eyebrow">Synthetic benchmark · Article retrieval</div>
<h1>Which article comes first?</h1>
<p id="meta"></p><p>This test measures retrieval only. It does not evaluate Dottie’s answers.</p>
<p>The original formula let two weak matches outrank one strong match. The revised hybrid limits that keyword bonus and reads each short article in full.</p></header>
<div id="sets" role="group" aria-label="Question set">
<button data-set="holdout">Fresh holdout</button>
<button data-set="original">Original questions</button>
<button data-set="misses">Original hybrid misses</button>
</div>
<div class="controls">
<label>Question type<select id="kind"></select></label>
<label>Revised hybrid vs<select id="method">
<option value="legacy">Original hybrid</option><option value="cosine">Passage cosine</option>
<option value="bounded">Bounded hybrid</option><option value="article">Article cosine</option>
<option value="bm25">BM25</option>
</select></label>
<label>Rank 1 outcome<select id="change">
<option value="">All outcomes</option><option value="1">Gained</option><option value="-1">Lost</option>
<option value="0">Unchanged</option><option value="miss">Revised hybrid missed</option>
</select></label>
</div>
<section><div class="flex"><h2>Retrieval scores</h2><span id="count" role="status"></span></div>
<div id="summary">
<table aria-label="Scores and revised hybrid differences for filtered questions">
<thead><tr><th scope="col">Method</th><th scope="col">Rank 1</th><th scope="col">Top 3</th><th scope="col">MRR@10</th></tr></thead>
<tbody id="scores"></tbody><tfoot id="differences"></tfoot></table>
<p id="changes"></p>
<small>Rank 1 and Top 3 count questions with an expected article in those positions.
MRR@10 averages the reciprocal of its first rank and counts a miss as zero.</small>
</div>
<details><summary>How the six methods rank articles</summary>
<p><b>BM25</b> scores matching terms. <b>Passage cosine</b> uses the best matching passage from each article
with <span id="model"></span>. <b>Article cosine</b> uses EmbeddingGemma on each complete short article.</p>
<p><b>Original hybrid</b> combines the BM25 and passage cosine rankings with equal-weight reciprocal rank fusion
(k = <span id="k"></span>). <b>Bounded hybrid</b> adds a small bonus to passage cosine.
The bonus is 0.02 divided by the BM25 rank, or zero outside the BM25 top 10.</p>
<p><b>Revised hybrid</b> reranks the combined top 10 lists from BM25 and passage cosine.
It uses 75% article cosine and 25% passage cosine, then adds the same BM25 bonus.
The revision changes the model inputs and the ranking rule, so the comparison cannot isolate the effect of fusion alone.</p>
</details></section>
<article id="example">
<div class="flex"><h2>Inspect a question</h2>
<div class="browse">
<button id="prev" aria-label="Previous question">←</button>
<select id="pick" aria-label="Choose question"></select>
<button id="next" aria-label="Next question">→</button>
</div>
<select id="depth" aria-label="Candidate list depth"><option value="3">Top 3 articles</option><option value="10">Top 10 articles</option></select>
</div>
<div aria-live="polite"><p id="question"></p>
<p><b>Expected article</b> · <span id="expected"></span></p>
<small>Green shading marks the expected article in each list.</small>
<p id="review"><b>Why the original hybrid missed rank 1</b><span id="reason"></span></p></div>
<div id="lists"></div>
</article>
</main>
<script id="data" type="application/json">DATA_HERE</script>
<script>
'use strict';
const $=id=>document.getElementById(id);
const {titles,sets,reviews,model,chunks,k}=JSON.parse($('data').textContent);
const methods={bm25:'BM25',cosine:'Passage cosine',legacy:'Original hybrid',
  bounded:'Bounded hybrid',article:'Article cosine',hybrid:'Revised hybrid'};
sets.misses=sets.original.filter(row=>Object.hasOwn(reviews,row.id));
$('meta').textContent='Both question sets use the same '+Object.keys(titles).length+' synthetic articles and '+chunks+' passages.';
$('model').textContent=model;
$('k').textContent=k;
let rows=[],matches=[];

function inspect(){
  const row=matches[$('pick').selectedIndex];
  if(!row)return;
  $('question').textContent=row.text;
  $('expected').textContent=row.relevant.map(id=>titles[id]).join(' or ');
  $('review').hidden=!Object.hasOwn(reviews,row.id);
  $('reason').textContent=reviews[row.id]||'';
  $('lists').replaceChildren();
  for(const [key,name] of Object.entries(methods)){
    const column=document.createElement('div');
    column.className='column '+key;
    const rank=row.ranks[key],top=row.rankings[key].slice(0,Number($('depth').value));
    column.innerHTML='<h3>'+name+'</h3><p class="rank">'+
      (rank?'Expected at #'+rank:'Outside top 10')+'</p>';
    const list=document.createElement('ol');
    top.forEach((id,index)=>{
      const item=document.createElement('li'),num=document.createElement('span');
      num.className='num';
      num.textContent=index+1;
      item.append(num,titles[id]);
      if(row.relevant.includes(id))item.className='hit';
      list.append(item);
    });
    column.append(top.length?list:'No results');
    $('lists').append(column);
  }
}

function score(){
  const n=matches.length,stats={};
  const cell=(value,ratio)=>'<td>'+value+'<div aria-hidden="true" class="track"><div style="width:'+
    ratio*100+'%"></div></div></td>';
  const hits=count=>cell(count+' <small>of '+n+'</small>',count/n);
  $('scores').innerHTML=Object.entries(methods).map(([key,name])=>{
    const ranks=matches.map(row=>row.ranks[key]).filter(Boolean);
    const first=ranks.filter(r=>r===1).length,three=ranks.filter(r=>r<=3).length;
    const mrr=ranks.reduce((sum,r)=>sum+1/r,0)/n;
    stats[key]=[first,three,mrr];
    return '<tr class="'+key+'"><th scope="row">'+name+'</th>'+hits(first)+hits(three)+
      cell(mrr.toFixed(4),mrr)+'</tr>';
  }).join('');
  const baselines=new Set(['cosine','legacy',$('method').value]);
  $('differences').innerHTML=[...baselines].map(key=>{
    const cells=stats.hybrid.map((value,i)=>{
      const diff=Number((value-stats[key][i]).toFixed(4));
      const tone=diff>0?'gain':diff<0?'loss':'';
      return '<td class="'+tone+'">'+(diff>0?'+':'')+(i===2?diff.toFixed(4):diff)+'</td>';
    });
    return '<tr><th scope="row">Revised vs '+methods[key]+'</th>'+cells.join('')+'</tr>';
  }).join('');
}

function filter(){
  const kind=$('kind').value,change=$('change').value,method=$('method').value;
  const delta=row=>Number(row.ranks.hybrid===1)-Number(row.ranks[method]===1);
  matches=rows.filter(row=>(!kind||row.kind===kind)&&
    (!change||(change==='miss'?row.ranks.hybrid!==1:delta(row)===Number(change))));
  const n=matches.length,previous=$('pick').value;
  $('count').textContent=n?n+' of '+rows.length+' questions':'No matches. Try another filter.';
  $('summary').hidden=$('example').hidden=!n;
  $('pick').replaceChildren(...matches.map(r=>new Option(r.id+' · '+r.kind,r.id)));
  if(!n)return;
  const gained=matches.filter(r=>delta(r)===1).length,lost=matches.filter(r=>delta(r)===-1).length;
  $('changes').textContent='Revised hybrid vs '+methods[method]+' at rank 1 · '+
    gained+' gained · '+lost+' lost · '+(n-gained-lost)+' unchanged';
  score();
  $('pick').selectedIndex=Math.max(0,matches.findIndex(r=>r.id===previous));
  inspect();
}

function selectSet(key){
  rows=sets[key];
  for(const button of document.querySelectorAll('[data-set]')){
    button.setAttribute('aria-pressed',button.dataset.set===key);
  }
  const kinds=[...new Set(rows.map(row=>row.kind))];
  $('kind').replaceChildren(new Option('All types',''),
    ...kinds.map(kind=>new Option(kind[0].toUpperCase()+kind.slice(1),kind)));
  $('change').value='';
  filter();
}
for(const button of document.querySelectorAll('[data-set]')){
  const key=button.dataset.set;
  button.append(' · '+sets[key].length);
  button.onclick=()=>selectSet(key);
}
for(const id of ['kind','method','change'])$(id).onchange=filter;
for(const id of ['pick','depth'])$(id).onchange=inspect;
for(const [id,step] of [['prev',-1],['next',1]])$(id).onclick=()=>{
  $('pick').selectedIndex=($('pick').selectedIndex+step+matches.length)%matches.length;
  inspect();
};
selectSet('holdout');
</script></body></html>"""


if __name__ == "__main__":
    build()
