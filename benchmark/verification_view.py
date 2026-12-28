"""Build the standalone evidence ledger from the saved synthetic review."""

import json
import re

from .verification import body_sections
from .verification_eval import RESULTS, REVIEWS, checked_decisions, evaluate, read
from .verify_run import ROOT, cases, require


def ledger():
    results = read(RESULTS)
    audits = read(REVIEWS)
    require(results == evaluate(audits), "Saved scores differ from the review")
    decisions = checked_decisions(audits)
    pages, _, lookup = cases()
    library = {}
    for p in pages:
        headings = re.findall(r"^## (.+)$", p["body"], flags=re.M)
        library[p["id"]] = dict(title=p["title"],
                                sections=list(zip(headings, body_sections(p), strict=True)))
    rows = []
    for row in results["details"]:
        key = row["key"]
        dataset, q, _ = lookup[key]
        d = decisions[key]
        require(row["id"] == q["id"] and dataset == row["dataset"]
                and d["page"] == row["returns"]["verified"]
                and d["reason"] == row["decision"], "Inconsistent saved review")
        summary = results["summary"][dataset]["all"]
        quotes = {}
        for a in d["anchors"]:
            section = a["section"]
            body = library[d["inspected"]]["sections"][section - 1][1]
            quotes.setdefault(section, []).append(body[a["start"]:a["end"]])
        rows.append(dict(id=q["id"], dataset=dataset, question=q["text"], kind=q["kind"],
                         target=row["target"], reference=q["section"], before=row["returns"]["sections"],
                         first=row["first"]["sections"], after=d["page"], reason=d["reason"],
                         note=d["note"], inspected=d["inspected"], quotes=quotes,
                         removed=q["id"] in summary["false_matches_removed"],
                         recovered=q["id"] in summary["recovered"]))
    require(len(rows) == len({r["id"] for r in rows}) == len(lookup), "Incomplete ledger")
    return dict(rows=rows, pages=library)


HTML = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Evidence review · Synthetic benchmark</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f4f6f7;color:#183146;font:15px/1.52 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:1120px;margin:auto;padding:34px 24px 64px}
h1{font-size:clamp(28px,5vw,39px);letter-spacing:-.04em;margin:3px 0 6px;line-height:1.2}
p{margin:8px 0 16px;max-width:86ch}
small,.muted{color:#52697b;font-size:13px}
label,small{font-weight:650}
.kicker{font-size:12px;font-weight:750;letter-spacing:.12em;color:#126957;text-transform:uppercase}
nav,.line,.filters{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.line{justify-content:space-between;margin:16px 0}
button,input{font:inherit;font-size:14px;padding:8px 13px;background:white;border:1px solid #cbd5dd;color:inherit;border-radius:8px}
button,summary{cursor:pointer}
button:hover,summary:hover{background:#edf4f7}
button[aria-pressed=true]{background:#17374e;color:white;border-color:#17374e}
button:focus-visible,input:focus-visible,summary:focus-visible{outline:3px solid #2989cf;outline-offset:2px}
input{width:min(100%,340px)}
.metrics,.compare{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:14px 0}
.metrics div,.compare div{background:#fff;padding:14px 18px;border-radius:9px;border:1px solid #dae2e7}
.metrics strong{display:block;font-size:24px;letter-spacing:-.03em;font-variant-numeric:tabular-nums}
.metrics strong span{color:#08715a}
details.case{background:white;border:1px solid #dbe3e8;border-radius:10px;margin:9px 0}
summary{padding:14px 18px;border-radius:9px}
summary::marker{color:#687e90}
.case>summary{display:grid;grid-template-columns:14px 52px 1fr auto;gap:8px;align-items:center;font-weight:600;list-style:none}
.case>summary::before{content:'+';color:#49728b}
.case[open]>summary::before{content:'−'}
.case[open]>summary{border-bottom:1px solid #e1e8ee;border-radius:9px 9px 0 0}
code{font-size:13px;color:#617787}
.tag{font-size:12px;padding:4px 10px;border-radius:6px;color:#095d4b;background:#daf4e9}
.held{background:#fcf0da;color:#7e4b08}
.body{padding:2px 20px 18px}
.compare div{background:#f6f9fb;border:0;padding:12px;font-size:14px}
.compare small{display:block;margin-bottom:4px}
blockquote{margin:6px 0;padding:6px 13px;border-left:3px solid #65a995;background:#f5faf8}
.source{margin:15px 0 0}
.source summary{font-size:14px;padding:7px 0;color:#165e88}
.context{white-space:pre-wrap;padding:14px 18px;background:#f5f7fa;border-radius:8px;max-width:90ch}
@media(max-width:690px){
 main{padding:20px 12px}.metrics{gap:5px}.metrics div{padding:8px}.metrics strong{font-size:17px}
 .metrics small{font-size:11px;display:block;min-height:34px}.compare{grid-template-columns:1fr;gap:4px}
 .case>summary{grid-template-columns:12px 1fr auto;padding:10px}.case>summary .question{grid-column:2/-1;grid-row:2}
 .body{padding:2px 12px 14px}.filters button{font-size:13px;padding:7px}input{width:100%}
}
</style>
</head>
<body>
<main>
<div class="kicker">Synthetic benchmark &nbsp; / &nbsp; Offline report</div>
<h1>Evidence review</h1>
<p>Independent AI reviewers read both complete candidate articles for each question, blind to the reference answers and retrieval scores. Code checked each article choice and exact quotation against its section before scoring. A hold keeps both candidates for review.</p>
<div class="line">
<nav aria-label="Question set"><button data-set="fresh" aria-pressed="true">Fresh</button><button data-set="original" aria-pressed="false">Original</button></nav>
<small>Before → After &nbsp; · &nbsp; Section retrieval → Evidence review</small>
</div>
<div class="metrics" id="metrics"></div>
<nav class="filters" aria-label="Filter by outcome" id="filters"></nav>
<div class="line">
<label id="count" aria-live="polite" for="search"></label>
<input id="search" type="search" aria-label="Search questions, IDs or articles" placeholder="Search questions, IDs or articles">
</div>
<div id="ledger"></div>
<noscript>Enable JavaScript to browse this offline report.</noscript>
</main>
<script type="application/json" id="data">__DATA__</script>
<script>
"use strict";
const byId = id => document.getElementById(id);
const {rows,pages} = JSON.parse(byId("data").textContent);
const sets = document.querySelectorAll("[data-set]");
let dataset = "fresh", choice = "All";
const filters = {
  "All": () => true,
  "False matches removed": r => r.removed,
  "Recovered answers": r => r.recovered,
  "Held": r => !r.after,
  "Supported": r => !!r.after
};
function add(parent, tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  parent.append(node);
  return node;
}
function article(id) { return id + " · " + pages[id].title; }
function entry(row) {
  const card = add(byId("ledger"), "details", null, "case");
  const heading = add(card, "summary");
  add(heading, "code", row.id);
  add(heading, "span", row.question, "question");
  const outcome = row.removed ? "False match removed" : row.recovered ? "Recovered" : row.after ? "Supported" : "Held";
  add(heading, "span", outcome, row.after ? "tag" : "tag held");
  card.addEventListener("toggle", () => {
    if (!card.open || card.children.length > 1) return;
    const body = add(card,"div",null,"body");
    const comparison = add(body,"div",null,"compare");
    function cell(title, value) {
      const box = add(comparison, "div");
      add(box, "small", title);
      add(box, "span", value);
    }
    cell("Expected", row.target ? article(row.target) + " · §" + row.reference : "Hold for review");
    cell("Before", row.before ? "Returned " + article(row.before) : "Held · Top candidate " + article(row.first));
    cell("After", row.after ? "Supported · " + article(row.after) : "Held · " + row.reason);
    add(body,"p",row.note);
    add(body,"small","Evidence from " + article(row.inspected));
    if (!Object.keys(row.quotes).length) add(body,"div","No passage cited.", "muted");
    for (const [section,quotes] of Object.entries(row.quotes)) {
      const [title,full] = pages[row.inspected].sections[Number(section)-1];
      const source = add(body,"div",null,"source");
      add(source,"strong","§" + section + " · " + title);
      for (const quote of quotes) add(source,"blockquote",quote);
      const context = add(source,"details");
      add(context,"summary","Read full section");
      add(context,"div",full,"context");
    }
  });
  return card;
}
function render() {
  const group = rows.filter(r => r.dataset === dataset);
  for (const btn of sets) {
    btn.setAttribute("aria-pressed",btn.dataset.set === dataset);
    const key = btn.dataset.set;
    btn.textContent = key[0].toUpperCase()+key.slice(1)+" · "+rows.filter(r=>r.dataset===key).length;
  }
  byId("metrics").replaceChildren();
  function metric(title, test) {
    const total = key => group.filter(r=>test(r,r[key])).length;
    const box = add(byId("metrics"),"div");
    add(box,"small",title);
    const num = add(box,"strong",total("before")+" → ");
    add(num,"span",total("after"));
  }
  metric("Correct articles",(r,x)=>x && x===r.target);
  metric("Unsupported returns",(r,x)=>x && !r.target);
  metric("Wrong articles",(r,x)=>x && r.target && r.target!==x);
  for (const btn of byId("filters").children) {
    const name = btn.dataset.filter;
    btn.textContent = name+" · "+group.filter(filters[name]).length;
    btn.setAttribute("aria-pressed",name===choice);
  }
  const query = byId("search").value.trim().toLowerCase();
  const matches = group.filter(filters[choice]).filter(r =>
    [r.id,r.question,r.reason,r.kind,...[r.first,r.inspected,r.target].filter(Boolean).map(article)]
      .join(" ").toLowerCase().includes(query));
  byId("count").textContent = matches.length+" of "+group.length+" questions";
  byId("ledger").replaceChildren();
  if (!matches.length) add(byId("ledger"),"p","No matches. Clear the search or choose a different filter.");
  matches.forEach((r,i) => { entry(r).open = i===0; });
}
for (const btn of sets) btn.onclick = () => { dataset = btn.dataset.set; render(); };
for (const name of Object.keys(filters)) {
  const btn = add(byId("filters"),"button",name);
  btn.dataset.filter = name;
  btn.onclick = () => { choice = name; render(); };
}
byId("search").oninput = render;
render();
</script>
</body>
</html>
"""


def main():
    data = json.dumps(ledger(), ensure_ascii=True, separators=(",", ":"), allow_nan=False)
    output = ROOT / "verification.html"
    output.write_text(HTML.replace("__DATA__", data.replace("<", r"\u003c")),
                      encoding="utf-8", newline="\n")
    print(output)


if __name__ == "__main__":
    main()
