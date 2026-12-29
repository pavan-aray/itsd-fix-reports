'use strict';

// Build once, locally. No runtime module loading, package dependencies or credentials.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function build() {
  const files = ['Workflow','Ranking','Jira','Guidance','KBIndex','HostedKB','Sheets','Main','PrivateTests'];
  const read = name => fs.readFileSync(path.join(__dirname,name),'utf8').replace(/\r\n/g,'\n');
  const classifier = read('../connectors/kb-review.cjs')
    .replace('const KBReview =','var KBReview =')
    .replace('scope[name] ||=','scope[name] = scope[name] ||')
    .replace(/^if \(typeof module .*module\.exports = KBReview;$/m,'');
  const code = ['var WEEKLY_HOSTED = true;',classifier,
    ...files.map(name => '// ' + name + '.gs\n' + read(name + '.gs'))].join('\n\n');
  if (/\brequire\s*\(|module\.exports|process\.env/.test(code)) throw Error('Unexpected host dependency.');
  new vm.Script(code);
  return {'Code.gs':code,'appsscript.json':read('appsscript.json')};
}

if (require.main === module) {
  const dest = process.argv[2];
  if (!dest || process.argv.length !== 3) throw Error('Provide one empty output directory.');
  const files = {...build(), 'HOSTED.md':fs.readFileSync(path.join(__dirname,'HOSTED.md'),'utf8'),
    'README.md':fs.readFileSync(path.join(__dirname,'README.md'),'utf8')
      .replace('[Ranking.gs](Ranking.gs)','[Code.gs](Code.gs)')};
  fs.mkdirSync(dest,{recursive:true});
  if (fs.readdirSync(dest).length) throw Error('Use a new directory to avoid replacing a deployment.');
  for (const [file,data] of Object.entries(files)) fs.writeFileSync(path.join(dest,file),data,{flag:'wx'});
}

module.exports = {build};
