---
'@noctcore/eslint-plugin-security': patch
---

`no-user-controlled-redirect` and `no-user-controlled-fetch-url` know more protocol handlers, so relative text that a runtime value can finish into one of them no longer pins the origin: application handlers (`steam`, `zoommtg`, `zoomus`, `jnlp`, `microsoft-edge`, `msteams`, `slack`, `discord`, `tg`, `skype`, `mailto`, `tel`, `sms`, `sip`, `facetime`, `ssh`, `vnc`, `rdp`, `git`, `svn`, `nfs`, `afp`, `dav`, `webcal`, `magnet`, `irc`, `rtsp`, `itms`, `macappstore`, `shortcuts`, `x-apple.systempreferences`, `x-man-page`, `apt`, `snap`, `cursor`, `vscodium`, `jetbrains`, `idea`, `github-desktop`, `x-github-client`, `notion`, `obsidian`, `spotify`, `whatsapp` and a few more) and every scheme that starts with `ms-` (`ms-teams`, `ms-screenclip` and whatever Windows adds). `` res.redirect(`steam${x}`) `` and `` fetch(`ms-teams${x}`) `` are now reported. It is still a list: a handler it does not name is not seen.
