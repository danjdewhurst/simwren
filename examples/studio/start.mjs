if (Number(process.versions.node.split(".")[0]) < 24) {
  console.error("This game requires Node.js 24 or later. Install Node.js 24 or 26 and retry.");
  process.exit(1);
}
import("./examples/studio/standalone.js").catch(error => {
  console.error("Cannot start game.", error.message);
  if (!error.message.includes("Set PORT")) console.error("Extract the complete archive again or re-export the project.");
  process.exitCode = 1;
});
