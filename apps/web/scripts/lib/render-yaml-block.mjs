/**
 * Refactor 2 PR 7: `render.yaml`'s si-web-staging service, from its `name:` line to the next top-level key, or to the
 * end of the file when it is the last block; null when there is no such service. Text-based: the YAML is authored
 * here, so a line-oriented read is unambiguous. Any line starting at column 0 ends the block, a `#` comment included, so
 * indent a comment inside it. Each caller decides what a missing block means.
 */
export function stagingWebBlock(yaml) {
  const start = yaml.indexOf("name: si-web-staging");
  if (start === -1) return null;
  const rest = yaml.slice(start);
  const end = rest.search(/\n\S/);
  return end === -1 ? rest : rest.slice(0, end);
}
