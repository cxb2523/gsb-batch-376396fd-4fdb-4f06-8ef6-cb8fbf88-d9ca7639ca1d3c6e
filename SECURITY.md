# Security policy

## Supported versions

Studio is at version 0.2, an early release. Only the latest commit on the default branch receives fixes.

## How Studio is meant to be run

Studio is a **local, single-user tool**. Know these properties before you change the defaults:

- **There is no login and no access control.** Whoever can reach the server's port can read and change every project,
  make the server read any media file the server process may read (imports take file paths), and make it write
  exports to any path it may write.
- The server therefore listens on **`127.0.0.1` only** by default. `STUDIO_HOST=0.0.0.0` exposes it to your network;
  only do that on a network you trust, and never on the public internet.
- Browsers: the HTTP API and the editor's WebSocket accept requests only from pages served by this computer
  (`localhost`, `127.x.x.x`, `[::1]`, any port) or by the Studio server itself when it is opened by IP address or a
  `.local` name. A page from another site gets 403, so it cannot read your projects or media or change them, and a
  hostile domain that resolves to your computer (DNS rebinding) is refused too. This does **not** protect against other
  programs on your computer or a malicious page served from `localhost`; there is no token yet. Opening the editor
  through a reverse proxy under a domain name is refused by the same rule.
- AI agents connected through MCP act with the same power as you in the editor. Review what an agent is asked to do,
  especially with file paths.
- Studio runs `ffmpeg`, `ffprobe` and (optionally) Python with arguments built from project data, as argument lists
  without a shell. (The optional storyboard workspace starts Remotion through a shell on Windows.)

Reports that one of these documented properties exists are welcome as feature requests (for example "add a token for
network use"), not as vulnerabilities.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Report it privately through GitHub's private vulnerability reporting: on the repository page, open the **Security**
tab and choose **Report a vulnerability**. Include what you found, how to reproduce it, the affected version (commit),
and its impact as you see it.

You can expect an acknowledgement and, once the problem is understood, a plan for a fix and a disclosure date agreed
with you. This is a volunteer project; there is no bug bounty.

<!-- Owner: private vulnerability reporting must be switched on in the repository settings (Security → Private
vulnerability reporting) before publishing, or replace this section with another private contact. See PROGRESS.md. -->
