/**
 * Read resolved versions out of a pnpm lockfile without a YAML dependency.
 *
 * pnpm 12 can emit two YAML documents (a boot document carrying the package-manager pin, then
 * the project document), and a package can appear several times: once under `packages:` and
 * again under `snapshots:` for every peer-suffix resolution (`vite@6.4.6(@types/node@...):`).
 * The reader therefore scans the whole text line-wise for `  name@version` keys - the exact
 * shape pnpm uses for both sections - and de-duplicates the captured versions.
 */

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const resolvedVersions = (lockText: string, name: string): string[] => {
    const pattern = new RegExp(`^ {2}'?${escapeRegExp(name)}@([^:'(\\s]+)`, 'gm')
    const versions = new Set<string>()
    for (const match of lockText.matchAll(pattern)) {
        if (match[1]) versions.add(match[1])
    }
    return [...versions]
}
