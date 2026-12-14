// Shared by the HEAD-based documentation check and the offline merge-base check.
export function adrSections(source) {
  const headings = [...source.matchAll(/^##\s+ADR-(\d{4})\b.*$/gm)];
  const sections = new Map();
  for (let index = 0; index < headings.length; index += 1) {
    const start = headings[index].index;
    const end = headings[index + 1]?.index ?? source.length;
    sections.set(headings[index][1], source.slice(start, end).trimEnd());
  }
  return sections;
}

export function adrImmutableBody(section) {
  return section.replace(/^-\s+(?:状态|Status)\s*[:：].*$/mi, "").trimEnd();
}

// DOCS_06: existing ADRs use both Chinese and English status labels.
export function adrStatus(section) {
  const raw = section.match(/^-\s+(?:状态|Status)\s*[:：]\s*(.+)$/mi)?.[1];
  if (!raw) return undefined;
  return raw.split(/[（(]/, 1)[0].trim();
}


export function parseDecisions(decisions, indexSource) {
  const failures = [];
  const adrIds = [...decisions.matchAll(/^##\s+ADR-(\d{4})\b/gm)].map((match) => match[1]);
  const duplicateAdrIds = adrIds.filter((id, index) => adrIds.indexOf(id) !== index);
  for (const id of new Set(duplicateAdrIds)) {
    failures.push({ kind: "adr", file: "docs/DECISIONS.md", reason: `duplicate ADR-${id}` });
  }
  const currentAdrSections = adrSections(decisions);
  for (const [id, section] of currentAdrSections) {
    if (!/^(?:Accepted|Proposed|Superseded)\b/.test(adrStatus(section) ?? "")) {
      failures.push({ kind: "adr-metadata", file: "docs/DECISIONS.md", reason: `ADR-${id} has no recognized status` });
    }
  }
  if (indexSource == null) {
    failures.push({ kind: "adr-index", file: "docs/DECISIONS_INDEX.md", reason: "ADR index is missing" });
  } else {
    const adrIndex = new Map();
    const source = indexSource;
    for (const match of source.matchAll(/^\|\s*ADR-(\d{4})\s*\|([^|\n]*)\|([^|\n]*)\|\s*$/gm)) {
      const id = match[1];
      if (adrIndex.has(id)) {
        failures.push({ kind: "adr-index", file: "docs/DECISIONS_INDEX.md", reason: `duplicate ADR-${id} index row` });
      }
      adrIndex.set(id, { title: match[2].trim(), status: match[3].trim() });
    }
    for (const [id, section] of currentAdrSections) {
      const indexed = adrIndex.get(id);
      if (!indexed) {
        failures.push({ kind: "adr-index", file: "docs/DECISIONS_INDEX.md", reason: `ADR-${id} is missing from index` });
        continue;
      }
      const title = section.match(/^##\s+ADR-\d{4}\s+(.+)$/m)?.[1].trim();
      if (indexed.title !== title) {
        failures.push({ kind: "adr-index", file: "docs/DECISIONS_INDEX.md", reason: `ADR-${id} index title differs from body` });
      }
      if (indexed.status !== adrStatus(section)) {
        failures.push({ kind: "adr-index", file: "docs/DECISIONS_INDEX.md", reason: `ADR-${id} index status differs from body` });
      }
    }
    for (const id of adrIndex.keys()) {
      if (!currentAdrSections.has(id)) {
        failures.push({ kind: "adr-index", file: "docs/DECISIONS_INDEX.md", reason: `ADR-${id} index row has no body` });
      }
    }
  }
  return { sections: currentAdrSections, failures };
}
export function changedAccepted(previous, current) {
  return [...previous].filter(([id, section]) => /^Accepted\b/.test(adrStatus(section) ?? "")
    && (!current.has(id) || adrImmutableBody(current.get(id)) !== adrImmutableBody(section))).map(([id]) => id);
}
