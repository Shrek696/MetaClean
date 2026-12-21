<p align="center">
  <img src="public/duck.png" width="100" alt="DuckGuard Security's yellow duck wearing sunglasses">
</p>

<h1 align="center">MetaClean</h1>

<p align="center">
  Remove hidden details from your photos before you share them.<br>
  Free · No account · No uploads · 20 languages
</p>

<p align="center"><strong><a href="https://shrek696.github.io/MetaClean/">Open MetaClean in your desktop browser →</a></strong></p>

## 1. Choose a photo

Drag a file onto the left card, click **Choose image**, or paste with **Ctrl+V** or **⌘V**. To see the original metadata, choose the original file. Clipboard apps sometimes convert images or remove metadata before pasting.

![MetaClean's drop area with the Paste and Choose image buttons](docs/images/choose.png)

## 2. Check what the photo reveals

The right card groups the details it found. GPS coordinates stay hidden until you click the eye. Click **Remove Metadata** to create a separate copy.

![A lake photo with four detected details including a hidden GPS location, camera model, date and time](docs/images/inspect.png)

## 3. Save the verified copy

Switch between **Before** and **After** to see what changed. When **Verified** appears, click **Download**. Share the file with `-clean` in its name. Your original stays unchanged.

![The verified result shows four details before cleaning, zero afterwards and the yellow Download button](docs/images/verified.png)

## Cleaning several photos?

Select several files at once, then click **Clean all images**. Use the arrows or the image counter to switch files. **Download ZIP** includes verified copies only. Check the verified count if a file failed.

![A batch of three verified images with navigation arrows, Download and Download ZIP buttons](docs/images/batch.png)

The screenshots use a test image with deliberately added example metadata. You can switch languages using the globe, change the theme using the sun or moon, and open help using the question mark.

> **Check the picture and filename before sharing.** Metadata removal cannot hide visible faces, signs, addresses, reflections or text. The downloaded filename keeps the original base name. Rename it if it reveals something personal.

## Supported files

| Format | Per image | Per batch |
| --- | --- | --- |
| JPEG / JPG, PNG and WebP still images | Up to 25 MiB and 40 megapixels | Up to 20 files and 100 MiB total |

Animated images, unsupported color profiles, damaged files and unusually large metadata blocks can be rejected. If verification fails, the app withholds that copy.

<details>
<summary><strong>How cleaning and privacy work</strong></summary>

- The desktop app processes files in memory in a browser worker. It has no upload service, analytics, ads, accounts or image database. The site host serves the app files. The app does not send it your photos.
- The scanner checks for GPS data, camera and device identifiers, timestamps, author details, editing software, comments, previews, EXIF, IPTC and XMP. It shows categories rather than every individual tag. Unrecognized private blocks can be removed even when their fields cannot be individually named.
- Format-specific readers rebuild the JPEG, PNG or WebP container without re-encoding the compressed image. Pixel dimensions and alpha are preserved. A minimal EXIF orientation tag or sanitized color profile may remain to keep the picture displaying correctly. These are reported separately from removable details.
- MetaClean scans the new file again, cross-checks it with ExifReader and asks the browser to decode it. **Verified** applies to the supported metadata checks. It does not certify that the picture is anonymous.
- Use the trash icon to clear the current file. In a batch, open the image counter and select **Clear all**. Closing or reloading the page also clears the session.

</details>

<details>
<summary><strong>Run and test locally</strong></summary>

Use Node.js 24 and npm. From the project folder run the following commands.

```sh
npm ci
npm run dev
```

Open the local address printed by Vite. To check the code, test real metadata fixtures and run the production build, use these commands.

```sh
npm run check
npm test
npm run build
npm run test:desktop
npm run preview
```

The desktop tests use Playwright with Microsoft Edge on Windows. On other desktop systems install Chromium with `npx playwright install chromium`. The tests use generated images, compare decoded pixels with Sharp and check metadata with independent readers. Clipboard tests use supplied test data without reading or changing the system clipboard.

The app uses HTML, CSS, TypeScript and Vite. The production files in `dist/` use relative asset paths and can be served from a GitHub Pages project directory. No application server is required.

</details>

## Credits and license

Built by [Shrek696](https://github.com/Shrek696) · DuckGuard Security. The [MIT license](LICENSE) covers the original code. The duck artwork and example imagery are excluded. [Third-party notices](public/notices.txt) cover bundled libraries, icons and fonts.
