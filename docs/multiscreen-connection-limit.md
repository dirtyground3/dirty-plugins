# DirtyMultiscreen: only five screens play over plain HTTP

DirtyMultiscreen shows a warning when the browser has run out of connections
to Stash. This page explains why it happens and how to play more screens.

## TL;DR

Put [Caddy](https://caddyserver.com/) in front of Stash, so the browser
reaches Stash over HTTPS with HTTP/2:

1. Install Caddy: `winget install CaddyServer.Caddy` on Windows,
   `brew install caddy` on macOS, or your distribution's `caddy` package on
   Linux. It is also a single download from
   [caddyserver.com/download](https://caddyserver.com/download).
2. Make a folder, and in it a file named `Caddyfile`, with no extension,
   containing:

   ```caddyfile
   {
       auto_https disable_redirects
   }

   https://localhost:9443 {
       reverse_proxy 127.0.0.1:9999
   }
   ```

   Change `127.0.0.1:9999` if Stash runs on another port or computer.
3. In that folder, run `caddy run`. The first time, allow Caddy to add its
   local certificate to your system's trusted certificates.
4. Open `https://localhost:9443` instead of `http://localhost:9999`. Every
   screen now plays, and the warning no longer appears. To reach Stash from
   other devices, see [Caddy](#caddy) below.
5. `caddy run` stops when you close it or restart the computer. To have Caddy
   start with the computer, follow
   [Starting Caddy with the computer](#starting-caddy-with-the-computer).

Or just copy these instructions into your favourite LLM.

For more details, read on.

## The problem

When you open Stash at an `http://` address, the browser talks to it over
HTTP/1.1. Over HTTP/1.1, every browser opens **at most six connections to
one server**, and a playing video keeps its connection open for as long as it
plays.

So with Stash on plain HTTP:

- five screens play, and one connection stays free for the rest of Stash;
- a sixth screen takes that last connection, and Stash stops answering this
  browser: next scenes, searches, the O counter and saved grids wait;
- any further screen never starts and keeps showing its loading spinner.

Short clips that download completely give their connection back, so a grid of
short clips can sometimes play more. The player warns only after it has
checked: when more than five screens are open, it sends Stash a tiny request,
and the warning appears only if that request gets no answer.

## The solution: HTTP/2 through a reverse proxy

HTTP/2 carries every request over a single connection, so the limit
disappears. Browsers use HTTP/2 only over HTTPS, and Stash itself serves
HTTP/1.1 even with its own HTTPS certificate (`stash.crt` and `stash.key`
beside its configuration, checked with Stash 0.32). The way to get HTTP/2 is a
reverse proxy in front of Stash that serves HTTPS.

The examples below cover what the connection limit needs. Stash's own
[reverse proxy guide](https://docs.stashapp.cc/guides/reverse-proxy/) has
setups for more proxies, serving Stash under a path such as `/stash`, and the
`external_host` setting for reaching Stash at a public address.

### Caddy

[Caddy](https://caddyserver.com/) serves HTTPS with HTTP/2 without extra
settings. Put this in a file named `Caddyfile`:

```caddyfile
{
	# Do not take port 80 for redirects from http:// to https://.
	auto_https disable_redirects
}

https://localhost:9443 {
	reverse_proxy 127.0.0.1:9999
}
```

Run `caddy run` in the same folder, then open `https://localhost:9443`
instead of `http://localhost:9999`. On its first start Caddy creates a local
certificate authority and asks to add it to your system's trusted
certificates, so the browser accepts the page without a warning.

To reach Stash from other devices, use a domain name that points to the Stash
computer in place of `localhost:9443`: Caddy then gets a public certificate on
its own. With an address that only works at home, each device has to trust
Caddy's local certificate authority instead.

### Starting Caddy with the computer

Caddy started with `caddy run` or `caddy start` stops when the computer
restarts. Only the Debian and Ubuntu packages already start it with the
computer. Run `caddy run` once by hand first, as in the [TL;DR](#tldr), so its
certificate is trusted, then stop it with Ctrl+C and set up one of these.

**Windows.** Open PowerShell as administrator and run the following, with
`$folder` set to the folder that holds your `Caddyfile`. It creates a scheduled
task that starts Caddy in the background when Windows starts, before anyone
signs in. It runs as your own user, so it keeps the certificate you already
trusted, and it restarts Caddy if it stops:

```powershell
$folder = "C:\Caddy"
$caddy = (Get-Command caddy).Source
Register-ScheduledTask -TaskName "Caddy" -Description "HTTP/2 reverse proxy in front of Stash" `
  -Action (New-ScheduledTaskAction -Execute $caddy -Argument "run --config `"$folder\Caddyfile`"" -WorkingDirectory $folder) `
  -Trigger (New-ScheduledTaskTrigger -AtStartup) `
  -Principal (New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U) `
  -Settings (New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0 -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1))
Start-ScheduledTask -TaskName "Caddy"
```

After changing the `Caddyfile`, run `Stop-ScheduledTask -TaskName Caddy` and
then `Start-ScheduledTask -TaskName Caddy`. `Unregister-ScheduledTask -TaskName
Caddy` removes the task.

**macOS.** Homebrew's service starts Caddy when you sign in. It reads its own
`Caddyfile` and keeps its own certificate authority, so copy your `Caddyfile`
there and trust the new certificate once:

```sh
cp Caddyfile "$(brew --prefix)/etc/Caddyfile"
brew services start caddy
caddy trust
```

After changing that `Caddyfile`, run `brew services restart caddy`.

**Linux.** The package's service reads `/etc/caddy/Caddyfile` and runs as the
`caddy` user with its own certificate authority. `enable --now` turns the
service on where the package leaves it off, as on Fedora and Arch, and
`reload` makes it read the new `Caddyfile`:

```sh
sudo cp Caddyfile /etc/caddy/Caddyfile
sudo systemctl enable --now caddy
sudo systemctl reload caddy
sudo caddy trust
```

After later changes, run `sudo systemctl reload caddy`. Some Linux browsers
keep their own list of trusted certificates, so you may have to import
`/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt` there too.

### nginx

nginx needs a certificate of your own. HTTP/2 must be turned on (`http2 on;`
from nginx 1.25.1, `listen 9443 ssl http2;` before that). The headers and the
long read timeout are the ones Stash's reverse proxy guide uses, and Stash's
live updates need the WebSocket headers:

```nginx
server {
    listen 9443 ssl;
    http2 on;
    ssl_certificate     /path/to/certificate.pem;
    ssl_certificate_key /path/to/key.pem;
    client_max_body_size 0;

    location / {
        proxy_pass http://127.0.0.1:9999;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $http_host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60000s;
        # Pass videos straight through instead of storing them first.
        proxy_buffering off;
    }
}
```

## Checking which protocol you use

Open the browser's developer tools on Stash, go to **Network**, right-click a
column heading and show **Protocol**. `http/1.1` means the limit applies;
`h2` or `h3` means it does not.

## Without a proxy

Keep the grid at five screens or fewer, for example 2 × 2 with one screen
added, or close screens in edit mode until the warning goes away.
