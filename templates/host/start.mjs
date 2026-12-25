// Start the game from any working directory. README.md lists the environment variables.
if (Number(process.versions.node.split(".")[0]) < 24) {
  console.error("This game requires Node.js 24 or later.");
  process.exit(1);
}
// Only a container can use the control socket. Without one, it would be open to the whole machine.
delete process.env.SIMWREN_CONTROL;
process.chdir(import.meta.dirname);
const { startProject } = await import("./dist/deploy/project.js");
await startProject();
