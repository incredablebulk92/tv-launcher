# TV Launcher – test module (TizenBrew)

A one-screen test for the custom launcher on the Samsung S95B. It checks:

1. **HDMI switching**: sends `KEY_HDMI2/3/4` to the TV's own remote-control interface in three ways (secure :8002 via the service, plain :8001 via the service, plain :8001 directly from the page).
2. **Launching apps**: Netflix and Prime via the Tizen API, the TV's REST API and its WebSocket. It can also list every installed app with its ID (so we can find Channel 4 and Stremio).
3. **Leaving**: double-tap Back, long-press Back (the Exit key), and `hide()` vs `exit()`.
4. **Auto-start**: every page load is time-stamped under "Recent loads", so you can see whether the TV reopened it at power-on.

## Files

```
package.json          TizenBrew module definition (app module + service)
app/index.html        The test page (all CSS/JS inline)
service/service.js    Small Node service (runs on the TV, 127.0.0.1:8095 only)
```

## 1. Put it on GitHub

1. Create a **public** repository, e.g. `tv-launcher`.
2. Upload the three files, keeping the folders (`package.json` at the top level, plus `app/` and `service/`).
   On github.com: *Add file → Upload files*, then drag the whole unzipped folder contents in.

TizenBrew reads modules through the jsDelivr CDN, which mirrors public GitHub repos.

## 2. Add it in TizenBrew

1. Open TizenBrew on the TV.
2. Press **Green** (on the Samsung remote press the **123** button for the on-screen colour keys) to open the Module Manager.
3. Choose **Add GitHub Module** and type `YOUR-GITHUB-NAME/tv-launcher`. Move focus off the text box to confirm.
4. Back on the TizenBrew home screen, launch **TV Launcher Test**.
5. Optional, for the auto-start test: TizenBrew **Settings → Autolaunch Settings → TV Launcher Test**.

## 3. TV setting to check first

Settings → General → External Device Manager → Device Connection Manager → **Access Notification**: set it to *First Time Only*.
The first time a `:8002` test runs, the TV shows a pop-up asking to allow "TV Launcher". Choose **Allow**. A token is then saved, so you won't be asked again.

## 4. Test checklist (photo of the screen is fine)

| # | Test | What to note |
|---|------|--------------|
| A | Diagnostics panel (top right) | Tizen API, Service, Browser, Model, TV OS, Token auth, Video sources |
| B | PS5 → *Service :8002* | Did the TV switch to HDMI 2? Any pop-up? |
| C | PS5 → *Service :8001* and *Browser :8001* | Same |
| D | Repeat B/C for PC (HDMI 3) and Fire TV (HDMI 4) | Only needed for methods that worked |
| E | *KEY_HDMI (cycle)* / *KEY_SOURCE (menu)* | Fallbacks, in case direct keys fail |
| F | Netflix → *Tizen API*, then *REST*, then *Socket* | Which one opened Netflix |
| G | *Get app list* (try all three) | Which worked. Note the IDs for Channel 4, Stremio, Prime, Netflix |
| H | Double-tap Back; hold Back | Did it leave? Does "Key: Exit (10182)" appear in the log next time? |
| I | Auto-start: leave the test page open, switch the TV off, wait a few minutes, switch on | Does it reopen? Check "Recent loads" |

After any test that switches away from TizenBrew, press Home, reopen TizenBrew and read the log. It's saved between visits.

## Updating the module

jsDelivr caches GitHub files, so changes can take a while to reach the TV. To force a refresh after editing a file, open
`https://purge.jsdelivr.net/gh/YOUR-GITHUB-NAME/tv-launcher/app/index.html` (and the same for `package.json` / `service/service.js`), then remove and re-add the module in TizenBrew.

## Undoing it

Remove the module in TizenBrew's Module Manager. To revoke the TV pairing, use *Forget pairing* in the test page, or remove "TV Launcher" under Device Connection Manager → Device List.
