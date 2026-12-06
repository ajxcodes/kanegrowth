# Release verification keys

This directory holds **public** keys only. No private key or certificate may ever be committed
here.

## Linux release key

`linux-release-key.asc` is the armored GPG public key of the KaneGrowth Linux release signer. The
operator generates it once, keeps the private half in the `LINUX_GPG_PRIVATE_KEY` GitHub Actions
secret (plus `LINUX_GPG_PASSPHRASE` when it is protected) and commits only the public half:

```bash
# Once, on the operator machine (never in CI, never in the repository):
gpg --full-generate-key                       # ed25519/ed25519, sign-only key
FPR="$(gpg --with-colons --list-secret-keys | awk -F: '/^fpr:/{print $10; exit}')"
gpg --armor --export "$FPR" > keys/linux-release-key.asc
gpg --armor --export-secret-keys "$FPR"         # paste into LINUX_GPG_PRIVATE_KEY
```

`FPR` is recorded in the release notes and should be quoted when the key is announced. The
release workflow copies `keys/linux-release-key.asc` to the assets as
`KaneGrowth-linux-release-key.asc` whenever Linux signing is configured, and every Linux
signature is verified against it before the release is published.

### Rotation

1. Generate the new key and replace both `LINUX_GPG_PRIVATE_KEY` and `LINUX_GPG_PASSPHRASE`.
2. Replace `keys/linux-release-key.asc` with the new public half in the same commit.
3. Keep the old public key in the release notes of already-published releases; never delete a
   published signature.

## Verifying a release

```bash
gh release download client-v<version> --pattern '*.asc' --pattern 'KaneGrowth*'
gpg --import KaneGrowth-linux-release-key.asc
gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
gpg --verify KaneGrowth_<version>_amd64.deb.asc KaneGrowth_<version>_amd64.deb
# rpm carries an embedded signature as well:
rpm --import KaneGrowth-linux-release-key.asc
rpm --checksig KaneGrowth-<version>-1.x86_64.rpm
```

A detached `.asc` with no matching artifact, or an artifact with no `.asc`, while
`SIGNING-STATUS.txt` records `linux=signed`, is a failed release. `verify-release.mjs
--require-linux-signed` enforces exactly that.
