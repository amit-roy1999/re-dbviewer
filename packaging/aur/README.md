# AUR package (`re-dbviewer-bin`)

Prebuilt-binary package for Arch / Omarchy / Manjaro that installs the release tarball (`re-dbviewer-<ver>-linux-x86_64.tar.gz`).

Publish / update (needs an AUR account with your SSH key):

```bash
git clone ssh://aur@aur.archlinux.org/re-dbviewer-bin.git
cp PKGBUILD .SRCINFO re-dbviewer-bin/ && cd re-dbviewer-bin
git add PKGBUILD .SRCINFO && git commit -m "re-dbviewer-bin 0.2.2" && git push
```

Release bump: set `pkgver`, put the tarball's sha256 from the release's `SHA256SUMS` into `sha256sums`, run `makepkg --printsrcinfo > .SRCINFO`, test with `makepkg -f` in a clean directory, then push to the AUR.
