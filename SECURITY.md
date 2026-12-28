# Security policy

## Report a vulnerability

Please report security problems privately, not in a public issue or forum post:
[report a vulnerability](https://github.com/dirtyground3/dirty-plugins/security/advisories/new).
You need a GitHub account.

Include:

- the plugin and its version, your Stash version and your operating system
- the steps that show the problem
- what someone could do with it

Leave out private paths, API keys and media from your library. Made-up examples are enough.

## Supported versions

Only the latest release of each plugin gets security fixes. They arrive as normal updates in Stash, and the
release notes mention them.

## What counts

Examples of problems to report here:

- the server program reads, changes or deletes files it should not
- a title, name or other text from the library runs as code in the page
- a plugin exposes private paths, settings or API keys
- someone could change the published packages

The plugins rely on Stash's own sign-in: anyone who can open your Stash can use them. Set a password in Stash if
other people can reach it.

Report problems in Stash itself to the [Stash project](https://github.com/stashapp/stash), and problems in other
plugins to their authors.
