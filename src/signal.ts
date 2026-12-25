// The only place that sends a signal. 0, -1 and the negated 1 address many processes, among them all of the
// user, so only the ID of one program is taken: an integer greater than 1.
export function sendSignal(id: number | undefined, name: NodeJS.Signals, group = false): boolean {
  if (id === undefined || !Number.isInteger(id) || id <= 1) return false;
  // A negative ID addresses the whole process group that the program leads.
  process.kill(group ? -id : id, name);
  return true;
}
