// The command that runs gh: `gh` on PATH, or, when SAWBUCK_GH_SCRIPT names a node script, that script run by node. The tests
// stand in for gh with such a script, since Windows cannot run a script with no .exe by its name (and execFileSync does not
// run a .cmd shim), so the release lane and `init --merge` take the script the same way they take gh.
export const ghCommand = () => (process.env.SAWBUCK_GH_SCRIPT ? [process.execPath, process.env.SAWBUCK_GH_SCRIPT] : 'gh');
