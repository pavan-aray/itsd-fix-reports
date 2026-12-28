"""Build the offline comparison with python -B -m benchmark.view."""
from hashlib import sha256
import json
from pathlib import Path

ROOT = Path(__file__).parent


def build():
    source = (ROOT / "fixtures.json").read_text(encoding="utf-8")
    results = json.loads((ROOT / "results.json").read_text(encoding="utf-8"))
    if sha256(source.encode()).hexdigest() != results["fixture_sha256"]:
        raise ValueError("Regenerate results for the current fixture before building the viewer.")
    fixtures = json.loads(source)
    questions = {q["id"]: q for q in fixtures["queries"]}
    data = {
        "titles": {p["id"]: p["title"] for p in fixtures["pages"]},
        "rows": [{**row, **questions[row["id"]]} for row in results["details"]],
        "model": results["model"],
        "chunks": results["chunks"],
        "k": results["rrf_k"],
    }
    payload = json.dumps(data, separators=(",", ":")).replace("<", r"\u003c")
    (ROOT / "comparison.html").write_text(HTML.replace("DATA_HERE", payload),
                                          encoding="utf-8", newline="\n")


HTML = """<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Retrieval comparison · Synthetic benchmark</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f5f6f1;color:#142f32;font:16px/1.5 system-ui,sans-serif}
main{max-width:1070px;margin:auto;padding:32px 4vw}h1,h2,p{margin:0}
h1{font:normal clamp(2.15rem,5vw,3.6rem)/1.2 Georgia,serif;letter-spacing:-.04em}
h2{font-size:1.18rem}small,label,footer,#meta{font-size:.88rem;color:#465f61}
.eyebrow{font:bold .76rem/2 monospace;text-transform:uppercase;letter-spacing:.12em;color:#006d5d}
header{border-left:4px solid #007963;padding-left:18px;margin-bottom:24px}
section,article{background:white;border:1px solid #d7dfd9;border-radius:14px;padding:20px}
.flex,form{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}
form{justify-content:start;margin:22px 0 12px}label{display:grid;gap:4px;font-weight:600}
button,select{padding:8px 12px;background:white;border:1px solid #94a9a3;border-radius:7px;color:inherit;font:inherit;cursor:pointer}
button:hover{background:#eaf6f1}:focus-visible{outline:3px solid #306bbc;outline-offset:2px}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;margin:10px 0}
th,td{width:25%;text-align:left;padding:9px 6px;border-bottom:1px solid #edf0ed}
thead{font-size:.84rem;color:#465f61}td{font-weight:650}
.track{height:6px;background:#ebefed;border-radius:5px;margin-top:4px}
.track div{height:100%;border-radius:inherit;background:var(--tone)}
#question{font:1.35rem/1.34 Georgia,serif;margin:12px 0}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:18px 0 0}
.column{border-top:4px solid var(--tone);padding-top:9px;font-size:.94rem}
ol{padding-left:24px;margin:8px 0}li{padding:5px 3px}.hit{background:#e3f4ea;color:#125436;font-weight:650}
footer{margin:20px 0}#example{min-width:0}#pick{max-width:100%}
@media(max-width:690px){.grid{grid-template-columns:1fr}section,article{padding:12px}
main{padding:20px 3vw}th,td{font-size:.85rem;padding:8px 2px}form label{flex:1}select{width:100%;min-width:0}}
</style>
<main>
<header><div class="eyebrow">Synthetic benchmark · Retrieval only</div>
<h1>Which page comes first?</h1>
<p id="meta"></p><p>Real Dottie performance remains unevaluated.</p></header>
<form>
<label>Question type<select id="kind"><option value="">All types</option><option value="literal">Literal</option><option value="paraphrase">Paraphrase</option><option value="contrast">Contrast</option></select></label>
<label>Compare against BM25<select id="method"><option value="hybrid">Hybrid</option><option value="cosine">Cosine</option></select></label>
<label>First place<select id="change"><option value="">All outcomes</option><option value="1">Gained</option><option value="-1">Lost</option><option value="0">Unchanged</option></select></label>
</form>
<section><div class="flex"><h2>Retrieval scores</h2><strong id="count" role="status"></strong></div>
<table aria-label="Scores for filtered questions"><thead><tr><th>Method</th><th>Rank 1</th><th>Top 3</th><th>MRR@10</th></tr></thead><tbody id="scores"></tbody></table>
<small>Hits count questions with an expected page in the first one or three results.
MRR@10 averages the reciprocal of its first rank, scoring zero for a miss.</small></section>
<br>
<article id="example">
<div class="flex"><h2>Inspect a question</h2><div>
<button id="prev" aria-label="Previous question">←</button>
<select id="pick" aria-label="Choose question"></select>
<button id="next" aria-label="Next question">→</button></div></div>
<div aria-live="polite"><p id="question"></p><p><b>Expected page</b> · <span id="expected"></span></p>
<div class="grid" id="lists"></div></div>
</article>
<footer id="foot"></footer>
</main>
<script>
'use strict';
const {titles,rows,model,chunks,k}=DATA_HERE;
const $=id=>document.getElementById(id);
const methods=[['bm25','BM25','#45618c'],['cosine','Cosine','#007562'],['hybrid','Hybrid','#985025']];
const label=id=>titles[id].replaceAll('&','&amp;').replaceAll('<','&lt;');
$('meta').textContent=rows.length+' questions · '+Object.keys(titles).length+' pages · '+chunks+' passages';
$('foot').textContent='Cosine uses '+model+'. Hybrid combines BM25 and cosine with reciprocal rank fusion (k = '+k+'). Green shading marks expected pages in the first three results.';
let matches=[];
function inspect(){
  const row=matches[$('pick').selectedIndex];
  if(!row)return;
  $('question').textContent=row.text;
  $('expected').textContent=row.relevant.map(id=>titles[id]).join(' or ');
  $('lists').innerHTML=methods.map(([key,name,color])=>{
    const rank=row.ranks[key], top=row.rankings[key].slice(0,3);
    const items=top.map(id=>'<li class="'+(row.relevant.includes(id)?'hit':'')+'">'+label(id)+'</li>').join('');
    return '<div class="column" style="--tone:'+color+'"><b>'+name+'</b> · '+
      (rank?'Expected #'+rank:'Outside top 10')+(items?'<ol>'+items+'</ol>':'<p>No results</p>')+'</div>';
  }).join('');
}
function filter(){
  const kind=$('kind').value, change=$('change').value, method=$('method').value;
  const delta=r=>Number(r.ranks[method]===1)-Number(r.ranks.bm25===1);
  matches=rows.filter(r=>(!kind||r.kind===kind)&&(!change||delta(r)===Number(change)));
  const n=matches.length;
  $('count').textContent=n?n+' of '+rows.length+' questions':'No matches. Try another filter.';
  $('scores').innerHTML=methods.map(([key,name,color])=>{
    const ranks=matches.map(r=>r.ranks[key]).filter(Boolean);
    const hits=max=>ranks.filter(r=>r<=max).length;
    const mrr=ranks.reduce((sum,r)=>sum+1/r,0)/n;
    const cell=(val,ratio)=>n?'<td>'+val+'<div aria-hidden="true" class="track"><div style="width:'+ratio*100+'%"></div></div></td>':'<td>—</td>';
    return '<tr style="--tone:'+color+'"><th scope="row">'+name+'</th>'+
      cell(hits(1),hits(1)/n)+cell(hits(3),hits(3)/n)+cell(mrr.toFixed(4),mrr)+'</tr>';
  }).join('');
  $('example').hidden=!n;
  $('pick').replaceChildren(...matches.map(r=>new Option(r.id+' · '+r.kind,r.id)));
  $('pick').selectedIndex=Math.max(0,matches.findIndex(r=>delta(r)!==0));
  inspect();
}
for(const id of ['kind','method','change'])$(id).onchange=filter;
$('pick').onchange=inspect;
for(const [id,step] of [['prev',-1],['next',1]])$(id).onclick=()=>{
  $('pick').selectedIndex=($('pick').selectedIndex+step+matches.length)%matches.length;
  inspect();
};
filter();
</script></html>"""


if __name__ == "__main__":
    build()
