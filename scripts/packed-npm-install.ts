import { join } from "node:path";

/** Use cached registry artifacts across npm scenarios while installing into each consumer's own tree. */
export function packedNpmInstall(matrixRoot: string, host: string, tarball: string, globalPrefix?: string) {
  return {
    cache: join(matrixRoot, "npm-cache"),
    args: [
      "install", "--ignore-scripts",
      ...(globalPrefix ? ["--global", "--prefix", globalPrefix, "--prefer-offline"] : []),
      host, tarball,
    ],
  };
}
