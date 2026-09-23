import fs from "node:fs/promises";
import esbuild from "esbuild";

// Obsidian exposes process in its renderer, but the web distribution has no native ORT.
// Scope the override to this dependency; never modify the host's process object.
export const transformersBrowserPlugin = {
	name: "transformers-browser-runtime",
	setup(build) {
		build.onLoad({ filter: /transformers\.web\.js$/ }, async ({ path }) => {
			const source = await fs.readFile(path, "utf8");
			const result = await esbuild.transform(source, { define: { process: "undefined" }, loader: "js" });
			return { contents: result.code, loader: "js" };
		});
	},
};
