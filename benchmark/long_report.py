"""Render the saved long-article benchmark locally without contacting models."""

from html import escape
import json

from .long_eval import (METHODS, NEGATIVE, PINS, POSITIVE, ROOT, assess, fixtures,
                        lexical, require, summaries, validate)

NAMES = {"article": "Whole article", "hybrid": "Revised hybrid", "sections": "Section cosine"}


def equal_volume(rows):
    """Secondary diagnostic. Never used to set cutoffs or change rankings."""
    test = [r for r in rows if r["split"] == "test"]
    budget = len(test) // 2
    result = {}
    for m in METHODS:
        highest = sorted(test, key=lambda r: (-r["methods"][m]["score"], r["id"]))[:budget]
        result[m] = {
            "budget": budget,
            "correct": sum(r["methods"][m]["rank"] == 1 for r in highest),
            "wrong": sum(bool(r["target"]) and r["methods"][m]["rank"] != 1 for r in highest),
            "unanswerable": sum(r["target"] is None for r in highest),
        }
    return {"all": result}


def table(counts, columns):
    header = "".join(f"<th>{label}</th>" for label, _, _ in columns)
    rows = []
    for method in METHODS:
        cells = []
        for _, kind, key in columns:
            values = counts[kind][method]
            denominator = "unsupported" if kind in NEGATIVE or key in (
                "rejected", "unsupported_returns") else "answerable"
            total = values["budget"] if "budget" in values else values[denominator]
            cells.append(f'<td>{values[key]}<small> / {total}</small></td>')
        rows.append(f'<tr><th scope="row">{NAMES[method]}</th>{"".join(cells)}</tr>')
    return (f'<div class="scroll"><table><thead><tr><th>Method</th>{header}</tr></thead>'
            f'<tbody>{"".join(rows)}</tbody></table></div>')


def case(row, q, titles, chunks, thresholds):
    proof = q["evidence"]
    expected = (f'<b>Expected</b> · {titles[q["source"]]} · Section {q["section"]}'
                f'<blockquote>{escape(proof)}</blockquote>' if proof else
                '<b>Expected</b> · Hold the result. No article supports this question.')
    flags = set() if proof else {"unsupported"}
    cards = []
    for method in METHODS:
        r = row["methods"][method]
        correct = r["rank"] == 1
        good = correct and r["accept"] if proof else not r["accept"]
        if not good:
            flags.add("decision")
        if proof and not correct:
            flags.add("article")
        if proof and not r["evidence_hit"]:
            flags.add("passage")
        status = "Returned" if r["accept"] else "Held"
        info = []
        for n, i in enumerate(r["passages"], 1):
            c = chunks[i]
            text = escape(c["text"])
            if proof and proof in c["text"]:
                text = text.replace(escape(proof), f"<mark>{escape(proof)}</mark>")
            info.append(f'<details><summary>{n} · {escape(c["heading"])}</summary><p>{text}</p></details>')
        match = ("Evidence in first" if r["evidence_hit"] else "Evidence in second"
                 if r["two_hit"] else "Evidence absent") if proof else "Unsupported"
        rank = f' · Target rank {r["rank"] or "beyond 10"}' if proof else ""
        cards.append(f"""<section><b>{NAMES[method]}</b>
<strong class="{'ok' if good else 'bad'}">{status}</strong>
<p>{titles[r['top'][0]]}</p><small>{match}{rank}<br>
Score {r['score']:.4f} · Cutoff {thresholds[method]:.4f}</small>{''.join(info)}</section>""")
    return f"""<article data-kind="{escape(q['kind'])}" data-flags="{' '.join(sorted(flags))}">
<small>{escape(q['id'])} · {escape(q['kind'])}</small><h3>{escape(q['text'])}</h3>
{expected}<div class="cards">{''.join(cards)}</div></article>"""


def main():
    pages, questions = fixtures()
    validate(pages, questions)
    data = json.loads((ROOT / "long-results.json").read_text(encoding="utf-8"))
    require(data["metadata"]["fixtures"] == PINS, "Fixture mismatch")
    chunks, _ = lexical(pages, questions)
    predictions = {r["id"]: {m: {k: r["methods"][m][k] for k in ("top", "score", "passages")}
                             for m in METHODS} for r in data["details"]}
    thresholds, rows = assess(questions, pages, chunks, predictions)
    counts = summaries(rows)
    require((thresholds, rows, counts) == (data["thresholds"], data["details"], data["summary"]),
            "Results disagree with the current evaluator")
    titles = {p["id"]: escape(p["title"]) for p in pages}
    queries = {q["id"]: q for q in questions}
    html = HEADER + table(counts["test"], [
        ("First article correct", "all", "top1"), ("Evidence in first chunk", "all", "evidence_hit"),
        ("Evidence in either of two", "all", "two_hit")])
    html += """<h2>After the cutoff</h2>
<p>Each method uses a score cutoff learned on separate calibration pairs.
Correct and wrong returns refer to the article, regardless of passage quality.</p>
<h3>Supported questions</h3>""" + table(counts["test"], [
        ("Correct return", "all", "accepted_correct"), ("Wrong return", "all", "accepted_wrong"),
        ("Held", "all", "held")])
    html += "<h3>Unsupported questions</h3>" + table(counts["test"], [
        ("Held", "all", "rejected"), ("Returned", "all", "unsupported_returns"),
        ("Near topic held", "near", "rejected"), ("Outside topic held", "outside", "rejected")])
    html += """<h2>Same number of results</h2>
<p>For a separate comparison, take each method's 36 highest scores across all 72 questions.
This fixes the review workload and ignores the cutoffs above.</p>""" + table(equal_volume(rows), [
        ("Correct article", "all", "correct"), ("Wrong article", "all", "wrong"),
        ("Unsupported", "all", "unanswerable")])
    kinds = "".join(f"<option>{k}</option>" for k in POSITIVE + NEGATIVE)
    html += f"""<h2>Question review</h2><p>Filters apply to the cases below. A miss by any method qualifies.
Expand a heading to inspect the passage and highlighted evidence.</p>
<div class="filters"><label>Show <select id="scope"><option value="">All questions</option>
<option value="article">First article misses</option><option value="passage">First chunk misses</option>
<option value="decision">Incorrect decisions</option><option value="unsupported">Unsupported</option>
</select></label><label>Type <select id="kind"><option value="">All types</option>{kinds}</select></label>
<output aria-live="polite"></output></div>"""
    html += "\n".join(case(r, queries[r["id"]], titles, chunks, thresholds)
                      for r in rows if r["split"] == "test")
    (ROOT / "long-comparison.html").write_text(html + FOOTER, encoding="utf-8", newline="\n")


HEADER = """<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Long article retrieval · Held-out test</title><style>
*{box-sizing:border-box}body{margin:0;background:#f4f6f8;color:#193046;font:15px/1.5 system-ui,sans-serif}
main{max-width:1100px;margin:auto;padding:36px 4%}h1,h2,h3,p{margin:0 0 10px}
h1{font-size:clamp(26px,4vw,38px);letter-spacing:-.04em}h2{margin-top:28px}h3{margin-top:16px;font-size:17px}
small,p{color:#506479}small{font-size:13px;font-weight:400}header{color:#09685d;font-weight:700;letter-spacing:.08em}
.scroll,article{border:1px solid #d8e1e8;background:white;border-radius:12px;overflow:auto}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;white-space:nowrap}
th,td{padding:9px 14px;text-align:right;border-bottom:1px solid #e7ebee}th:first-child{text-align:left}
td{font-weight:700}thead{background:#e6edf2;font-size:13px}tbody tr:last-child>*{border:0}
.filters{display:flex;gap:14px;align-items:center;flex-wrap:wrap;padding:12px 0;background:#f4f6f8;position:sticky;top:0}
select{font:inherit;padding:6px;border:1px solid #a7b7c6;color:inherit;border-radius:6px;background:white}
output{margin-left:auto}article{padding:18px;margin-bottom:16px;overflow-wrap:anywhere}article h3{margin-top:4px}
blockquote{border-left:3px solid #098977;margin:8px 0;padding-left:12px}.cards{display:grid;gap:12px;
grid-template-columns:repeat(3,minmax(0,1fr));margin-top:16px}section{background:#f6f8fa;border-radius:8px;padding:12px}
section p{margin:6px 0;color:inherit}strong{float:right;font-size:13px}.ok{color:#006854}.bad{color:#a83d18}
details{font-size:14px;margin-top:8px}summary{cursor:pointer;color:#195b85}mark{background:#ffe28e}
@media(max-width:800px){.cards{grid-template-columns:1fr}.filters{position:static}}
</style><main><header>SYNTHETIC BENCHMARK · HELD-OUT TEST</header><h1>Long article retrieval</h1>
<p>EmbeddingGemma ranks whole articles or individual sections. The revised hybrid combines article scores,
Nomic chunk scores and keyword ranks. All three search the same 18 fictional articles in nine pairs.</p>
<h2>Before the cutoff</h2><p>For supported questions, Gemma ranks chunks inside each method's first
article. Evidence counts only when the expected passage appears verbatim in the correct article.</p>"""

FOOTER = """</main><script>
const scope=document.querySelector('#scope'),kind=document.querySelector('#kind'),cases=document.querySelectorAll('article');
function filter(){
  let shown=0;
  for(const item of cases){
    item.hidden=!!((scope.value&&!item.dataset.flags.split(' ').includes(scope.value))||
                   (kind.value&&item.dataset.kind!==kind.value));
    if(!item.hidden) shown++;
  }
  document.querySelector('output').textContent=shown+' of '+cases.length+' questions';
}
document.addEventListener('change',filter);filter();
</script></html>
"""


if __name__ == "__main__":
    main()
