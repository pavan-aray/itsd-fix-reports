// Google-hosted private review. Only fixed decisions, source identifiers,
// digests and numeric scores survive a checkpoint. No model or external index.
var HostedKB = (function () {
  'use strict';

  function check(ok) {
    if (!ok) throw Error('Incomplete private KB review.');
  }

  function plain(html) {
    // Confluence storage XHTML. Keep headings for KBIndex and remove opaque
    // macros, images, attributes and scripts from the searchable text.
    return html.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, ' ')
      .replace(/<(script|style|ac:parameter|ac:plain-text-body)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<h([1-6])\b[^>]*>/gi, (_, level) => '\n' + '#'.repeat(Number(level)) + ' ')
      .replace(/<\/(?:h[1-6]|div|p|li|tr|blockquote)>|<br\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&(?:amp|gt|lt|quot|apos|nbsp|#\d+|#x[a-f0-9]+);/gi, raw => {
        const name = raw.slice(1,-1).toLowerCase();
        if (name[0] !== '#') return {amp:'&',gt:'>',lt:'<',quot:'"',apos:"'",nbsp:' '}[name];
        const n = name[1] === 'x' ? parseInt(name.slice(2),16) : Number(name.slice(1));
        return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
      }).trim();
  }

  // Sparse TF-IDF vectors stay in memory. A source change alters document
  // frequencies for other sections too, so recompute weights for each snapshot.
  function vectors(passages) {
    const counts = text => {
      const tf = new Map();
      const words = text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]{2,64}/gu) || [];
      for (const w of words) {
        if (!/^(the|an|and|can|how|do|does|it|my|of|for|or|to|is|in|on|with|from|what|where|when|this|was|are|you|your)$/.test(w))
          tf.set(w, (tf.get(w) || 0) + 1);
      }
      return tf;
    };
    const df = new Map();
    const docs = passages.map(p => {
      const tf = counts([p.title,p.heading,p.text].join(' '));
      for (const w of tf.keys()) df.set(w,(df.get(w) || 0) + 1);
      return {id:p.id, tf};
    });
    function unit(tf) {
      let sum = 0;
      for (const [word,n] of tf) {
        const weight = (1 + Math.log(n)) * (1 + Math.log((1 + docs.length)/(1 + (df.get(word) || 0))));
        tf.set(word,weight);
        sum += weight * weight;
      }
      for (const [word,weight] of tf) tf.set(word,weight / Math.sqrt(sum));
      return tf;
    }
    for (const doc of docs) unit(doc.tf);
    function cosine(q,d) {
      let score = 0;
      for (const [w,n] of q) score += n * (d.get(w) || 0);
      return Math.min(1,score);
    }
    return (problem,solution,articleId) => {
      const question = unit(counts(problem)), fix = unit(counts(solution));
      let best = null;
      for (const d of docs) {
        if (articleId && d.id !== articleId) continue;
        const q = cosine(question,d.tf), f = cosine(fix,d.tf);
        // Select by the question. Score the confirmed solution independently
        // on that same passage, never on an unrelated section.
        if (!best || q > best.q || (q === best.q && f > best.f)) best = {id:d.id,q,f};
      }
      return best;
    };
  }

  function prepare(cfg, deadline) {
    const pages = [], ledger = {}, byId = new Map(), digest = WeeklySheets.digest;
    let size = 0;
    WeeklyGuidance.confluence(cfg, page => {
      size += page.html.length;
      check(size <= 16000000 && page.html.length <= 1000000);
      const body = plain(page.html);
      const {id,title,url,version} = page;
      ledger[id] = [version,digest([title,page.html.replace(/\r\n?/g,'\n')])];
      if (!body) return; // Image-only pages count toward the completeness check.
      pages.push({id,title,url,body});
      byId.set(id,url);
    },deadline);
    check(pages.length && Date.now() < deadline);
    const fingerprint = digest([cfg.site,cfg.spaceId,Object.keys(ledger).sort().map(id=>[id,ledger[id]])]);
    const index = KBIndex.build(pages,{includePassages:true});
    const nearest = vectors(index.passages());
    check(Date.now() < deadline);
    const total = Object.keys(ledger).length;
    const catalog = {pages,total,unreadable:total-pages.length,complete:total===pages.length};
    const site = cfg.site.replace(/^https:\/\//,'').replace(/\/$/,'');
    function review(draft,current) {
      const conditions = new Map(current.map(c => [c.key,c.conditions]));
      const rows = KBReview.fromDraft(draft,2);
      const report = KBReview.build({site,rows,catalog,index:{build:() => index}});
      return report.rows.map((r,i) => {
        const input = rows[i];
        const id = r.article ? r.article.url.split('pageId=')[1] : '';
        check(!id || byId.get(id) === r.article.url);
        const score = nearest(input.problem,input.solution,id);
        check(score);
        // A strong topical overlap is a lead, never proof of coverage.
        let label = r.classification, reason = r.reason, action = r.action;
        let link = id ? byId.get(id) : '';
        if (!link && label === 'No match' && score.q > 0 && score.f > 0) {
          link = byId.get(score.id);
          label = 'Verify';
          reason = 'Related wording found. No verified procedure covers the full fix.';
          action = 'Check the linked candidate and the FAQ before proposing a new article.';
        }
        if (label === 'Covered' && (conditions.get(draft[i][0]) ||
            /\b(only|unless|except|automatically|depending on|based on|without|if|when)\b/i
              .test(input.problem + ' ' + input.solution))) {
          label = 'Verify';
          reason = 'A procedure matched, but the requested condition needs verification.';
          action = 'Confirm that the documented procedure applies under the requested condition.';
        }
        const [category, next] = WeeklyRanking.route(r.actor, input.screenshot, label);
        // Keep the procedure-specific check private. Prioritize evaluation
        // or the handoff when the documented route is already complete.
        const advice = label === 'Covered' ? next : action;
        return [String(r.row),r.rank,label,r.actor,r.topic,link,reason,category + ' — ' + advice,
          link ? score.q.toFixed(4) : '',link ? score.f.toFixed(4) : '', 'Untested'];
      });
    }
    return {ledger,fingerprint,review,stats:{...index.stats,total}};
  }

  function snapshot(state, prepared) {
    const old = state.kbLedger || {}, current = prepared.ledger;
    let added = 0, changed = 0, missing = 0;
    for (const id of Object.keys(current)) {
      if (!old[id]) added++;
      else {
        check(current[id][0] >= old[id][0]);
        if (old[id][1] !== current[id][1]) changed++;
      }
    }
    for (const id of Object.keys(old)) if (!current[id]) missing++;
    state.kbLedger = current;
    return {fingerprint:prepared.fingerprint, summary:prepared.stats.indexedPages + ' of ' +
      prepared.stats.total + ' articles indexed, ' +
      prepared.stats.sections + ' sections, ' + added + ' new, ' + changed + ' changed, ' +
      missing + ' no longer visible', at:new Date().toISOString()};
  }

  function pending(job) {
    return !!(job && job.phase === 'draft' && job.kb && job.kb.fingerprint &&
      job.kb.revision !== job.revision);
  }

  function view(job) {
    const header = ['Draft row','Rank','KB coverage','Who acted','Topic','Article or candidate',
      'Evidence check','Next action','Question cosine','Fix cosine','Dottie answer'];
    const kb = job && job.kb;
    if (!kb || job.phase === 'search' || job.phase === 'assess' || kb.revision !== job.revision || !kb.rows)
      return [header];
    return [header].concat(kb.rows);
  }

  return {prepare,snapshot,pending,view};
})();
