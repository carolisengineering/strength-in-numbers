/** A CI script's required variable: its value, or `<tool>: missing env <name>` on stderr and exit 1 when unset or empty. */
export function requireEnv(tool: string, name: string): string {
  const value = process.env[name];
  if (!value) {
    process.stderr.write(`${tool}: missing env ${name}\n`);
    process.exit(1);
  }
  return value;
}
