// pnpm hook: @prisma/client declares the prisma CLI and typescript as *optional*
// peers. pnpm links them when they exist anywhere in the workspace, which drags
// the CLI, Prisma Studio and TypeScript (~200 MB) into production images.
// The generated client (Prisma 7, prisma-client generator) does not need them at runtime.
function readPackage(pkg) {
  if (pkg.name === "@prisma/client") {
    for (const field of ["peerDependencies", "peerDependenciesMeta"]) {
      if (pkg[field]) {
        delete pkg[field].prisma;
        delete pkg[field].typescript;
      }
    }
  }
  return pkg;
}

module.exports = { hooks: { readPackage } };
