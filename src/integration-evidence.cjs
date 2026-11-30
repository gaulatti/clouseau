'use strict';

// Integration proof is bound to exact frozen bytes, never the reviewer's working checkout.
function validateEvidence(evidence, snapshot) {
  if (!Array.isArray(evidence) || !evidence.every(entry => entry &&
    Object.keys(entry).sort().join(',') === 'end,quote,source,start' &&
    typeof entry.source === 'string' && Object.hasOwn(snapshot.sources, entry.source) && Number.isSafeInteger(entry.start) && Number.isSafeInteger(entry.end) &&
    entry.start >= 1 && entry.end >= entry.start && typeof entry.quote === 'string' && entry.quote.trim() &&
    entry.end <= snapshot.sources[entry.source].content.split('\n').length &&
    entry.quote === snapshot.sources[entry.source].content.split('\n').slice(entry.start - 1, entry.end).join('\n'))) {
    throw new Error('Integration citations must quote exact frozen-source lines');
  }
  return evidence;
}

// A compact, explicitly bounded window is available even to tool-free harnesses. The complete local snapshot
// remains at the location named by the CLI; a window never authorizes claiming unseen lines were read.
function frozenSeam(seam, snapshot) {
  return {...seam, frozen_sources: [seam.a, seam.b].flatMap(end => {
    const file = snapshot.files.find(item => item.path === end.path);
    const source = file.head_source || file.base_source;
    const lines = snapshot.sources[source].content.split('\n');
    const start = lines.findIndex(line => line.trim() && line.length <= 2000);
    if (start < 0) return [];
    let endLine = start + 1;
    while (endLine < lines.length && endLine - start < 6 && lines.slice(start, endLine + 1).join('\n').length <= 2000) endLine++;
    return [{source, path: end.path, start: start + 1, end: endLine, quote: lines.slice(start, endLine).join('\n'),
      truncated: start > 0 || endLine < lines.length}];
  })};
}

function resolveUnitMissing(reports, rows, seams, snapshot, merged) {
  if (!merged.coverage) return;
  const complete = [];
  const dependencies = new Map();
  for (const {view, report} of reports) {
    let resolved = false;
    let missing = report.coverage.sources.some(item => item.state === 'missing');
    for (const item of report.coverage.dependencies) {
      let row;
      if (item.state === 'missing') row = rows.find(row => row.state === 'checked' && row.evidence?.length && seams.some(seam => {
        if (seam.id !== row.seam) return false;
        const ends = [seam.a, seam.b];
        return ends.some(end => end.unit === view.unit.id && view.unit.owned.includes(end.path)) &&
          ends.some(end => end.path === item.path && end.unit !== view.unit.id &&
            snapshot.files.find(file => file.path === end.path).head_source) &&
          ends.every(end => {
            const file = snapshot.files.find(file => file.path === end.path);
            const source = file.head_source || file.base_source;
            return row.evidence.some(proof => proof.source === source);
          });
      }));
      missing ||= item.state === 'missing' && !row;
      resolved ||= Boolean(row);
      dependencies.set(item.path, [...(dependencies.get(item.path) || []), {item, row}]);
    }
    const state = report.gates.find(gate => gate.name === 'review_completeness').state;
    complete.push(['satisfied', 'inapplicable'].includes(state) || (state === 'unresolved' && resolved && !missing));
  }
  for (const item of merged.coverage.dependencies) {
    if (item.state !== 'missing') continue;
    const entries = dependencies.get(item.path);
    if (entries.some(entry => entry.item.state === 'missing' && !entry.row)) continue;
    const row = entries.find(entry => entry.row).row;
    const evidence = row.evidence.map((proof, index) => {
      const id = `integration:${row.seam}:${index}`;
      if (!merged.evidence.some(entry => entry.id === id)) merged.evidence.push({...proof, id});
      return id;
    });
    Object.assign(item, {state: 'inspected', reason: `Integration checked seam ${row.seam}: ${row.reason}`.slice(0, 2000), evidence});
  }
  const gate = merged.gates.find(gate => gate.name === 'review_completeness');
  if (gate.state === 'unresolved' && complete.every(Boolean) &&
      ![...merged.coverage.sources, ...merged.coverage.dependencies].some(item => item.state === 'missing')) {
    gate.state = 'satisfied'; gate.reason = 'Integration supplied the missing cross-unit source evidence.';
  }
}

module.exports = {validateEvidence, frozenSeam, resolveUnitMissing};
