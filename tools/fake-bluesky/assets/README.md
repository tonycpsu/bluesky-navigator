# Walkthrough images

The photos the walkthrough's invented world shows: every avatar, post image and link-card
thumbnail. The fake serves the file for each image key (`world/images.mjs`, `browser/route.mjs`);
a key with no file here fails the run. Nothing is downloaded at record time, so a run shows the
same pictures every time and needs no image host.

## The rule

- **License:** public domain or CC0 only: CC0 1.0, the Public Domain Mark, or "public domain" as
  stated on the file's own source page (checked on that page, not only in search results). No CC
  BY or any other license, so the video needs no attribution. A file whose page also lists another
  license (for example a Flickr upload tagged both CC BY 2.0 and public domain) is not used.
- **Content:** no people (no face, no body, no hands), no logos, trademarks, watermarks or text
  overlays, and nothing that implies a real brand or organization. Each file was looked at before
  it was kept.

## Files

`manifest.json` lists every file with its image key, what it shows, the source page, the original
file URL and the rendition downloaded, the author and license as stated, the license URL (the CC0
deed, or the Commons public-domain template), the date retrieved, the size and the sha256 of the
stored file. The unit tests (`test/images.test.mjs`) check that every key the base world uses has a
file, that the hashes match, that only CC0 and public domain are listed, and that no file carries
metadata; the walkthrough's scene tests and the world builders' tests check the keys their worlds
use.

All files come from Wikimedia Commons, retrieved 2026-12-01 and 2026-12-02.

| file                     | use    | shows                                                                                   | license                   | author                           | source                                                                                                                                                           |
| ------------------------ | ------ | --------------------------------------------------------------------------------------- | ------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sourdough-crumb.jpg`    | post   | A round sourdough loaf cut in half, showing an open crumb, on a dark cutting board      | CC0 1.0                   | Nutrition, Food Safety & Health  | [Commons](https://commons.wikimedia.org/wiki/File:Sliced_loaf_of_sourdough_bread.jpg)                                                                            |
| `garden-tomatoes.jpg`    | post   | One ripe red cherry tomato next to a green one on the vine                              | Public domain             | Leon Brooks                      | [Commons](https://commons.wikimedia.org/wiki/File:Cherry_tomatoes_plant.jpg)                                                                                     |
| `ridge-sunrise.jpg`      | post   | Sunrise over a forested ridge, with low cloud in the valley and frost in the foreground | Public domain             | Forest Service - Northern Region | [Commons](<https://commons.wikimedia.org/wiki/File:Windy_Ridge_Sunrise_(51813134923).jpg>)                                                                       |
| `teapot-sketch.jpg`      | post   | A pencil drawing of a pewter teapot (Index of American Design rendering, 1935-1942)     | CC0 1.0 and public domain | Aaron Dermansky                  | [Commons](https://commons.wikimedia.org/wiki/File:Aaron_Dermansky,_Pewter_Teapot,_1935-1942,_NGA_25870.jpg)                                                      |
| `field-day-card.jpg`     | card   | A directional radio antenna on a lattice tower against a blue sky                       | CC0 1.0                   | Merja Partanen, Mikkeli, Finland | [Commons](https://commons.wikimedia.org/wiki/File:Antenna-178969.jpg)                                                                                            |
| `plant-swap-signup.jpg`  | card   | Tomato and basil seedlings growing in potting soil, seen from above                     | CC0 1.0                   | Tomwsulcer                       | [Commons](https://commons.wikimedia.org/wiki/File:Tomato_and_basil_plant_seedlings_growing_in_tray.JPG)                                                          |
| `plant-swap-map.jpg`     | card   | A community garden with raised beds, a gravel path and a red tool shed                  | CC0 1.0                   | Mikepascoe                       | [Commons](https://commons.wikimedia.org/wiki/File:Peak_to_Peak_Charter_School_educational_garden_with_raised_beds_and_shed,_Lafayette,_Colorado,_USA_-_2025.jpg) |
| `demo-reader.jpg`        | avatar | A tabby cat with a red collar looking out from a porch                                  | CC0 1.0                   | W.carter                         | [Commons](https://commons.wikimedia.org/wiki/File:Young_tabby_cat_keeping_watch.jpg)                                                                             |
| `orla-finch.jpg`         | avatar | A house finch perched on the top of a conifer                                           | Public domain             | GlacierNPS                       | [Commons](<https://commons.wikimedia.org/wiki/File:House_Finch_(Haemorhous_mexicanus)_(48490159096).jpg>)                                                        |
| `tobias-wren.jpg`        | avatar | A Carolina wren in the grass                                                            | Public domain             | Ken Thomas                       | [Commons](https://commons.wikimedia.org/wiki/File:Carolina_Wren-27527.jpg)                                                                                       |
| `pell-mill-bakery.jpg`   | avatar | Loaves of bread on the shelves of a wooden bread rack                                   | CC0 1.0                   | Clark Young                      | [Commons](<https://commons.wikimedia.org/wiki/File:Loaves_of_Bread_(Unsplash).jpg>)                                                                              |
| `sunita-varga.jpg`       | avatar | A red-eyed tree frog on a green leaf                                                    | Public domain             | Carey James Balboa               | [Commons](https://commons.wikimedia.org/wiki/File:Red_eyed_tree_frog_edit2.jpg)                                                                                  |
| `marlowe-quist.jpg`      | avatar | A great blue heron's head and neck among reeds                                          | Public domain             | Everglades NPS                   | [Commons](<https://commons.wikimedia.org/wiki/File:Great_Blue_Heron_NPS_Photo_G_Gardner_(41441992935).jpg>)                                                      |
| `harbor-radio-club.jpg`  | avatar | A lighthouse on a rocky headland above the sea                                          | CC0 1.0                   | Dsdugan                          | [Commons](https://commons.wikimedia.org/wiki/File:Point_Bonita_Lighthouse_1.jpg)                                                                                 |
| `dex-alder.jpg`          | avatar | A hand-etched copper circuit board                                                      | CC0 1.0                   | Tinux                            | [Commons](https://commons.wikimedia.org/wiki/File:Etched_circuit_board_after_cleaning.jpg)                                                                       |
| `ines-brandt.jpg`        | avatar | Six colored pencils in a row on a white surface                                         | CC0 1.0                   | Gageills                         | [Commons](https://commons.wikimedia.org/wiki/File:Six_colored_pencils.jpg)                                                                                       |
| `wilder-hollis.jpg`      | avatar | A forested canyon and mountainside under a clear sky                                    | CC0 1.0                   | Coconino National Forest         | [Commons](<https://commons.wikimedia.org/wiki/File:Fossil_Springs_Trail_(November_11,_2017)_(38419949812).jpg>)                                                  |
| `lumen-park-library.jpg` | avatar | A stack of four old leather-bound books                                                 | CC0 1.0                   | Ch. Maderthoner                  | [Commons](https://commons.wikimedia.org/wiki/File:Old_Books_05.JPG)                                                                                              |
| `juno-abara.jpg`         | avatar | A semipalmated sandpiper on a beach next to sea bluebells                               | Public domain             | USFWS Alaska (Peter Pearsall)    | [Commons](<https://commons.wikimedia.org/wiki/File:Semipalmated_sandpiper_on_beach_(51101308556).jpg>)                                                           |
| `rafferty-oyelaran.jpg`  | avatar | A golden retriever puppy lying on gravel with an orange ball                            | Public domain             | Simona65 (Italian Wikipedia)     | [Commons](https://commons.wikimedia.org/wiki/File:Golden_Retriever_with_red_ball.jpg)                                                                            |
| `bexley-tran.jpg`        | avatar | A ball of pink wool yarn on a crocheted fabric                                          | CC0 1.0                   | Lesekreis                        | [Commons](https://commons.wikimedia.org/wiki/File:Knitting_Wool.JPG)                                                                                             |
| `calder-yoon.jpg`        | avatar | A brass Morse telegraph key and register on a wooden base, in a museum                  | CC0 1.0                   | Wilfredor                        | [Commons](https://commons.wikimedia.org/wiki/File:Morse_telegraph_instrument_in_the_Museu_Ferrovi%C3%A1rio,_Curitiba.jpg)                                        |

## Sizes and format

Each file was cropped (avatars centered on the subject), resized and re-encoded as a baseline
JPEG (ffmpeg, quality scale 4, about 80) with all metadata segments (EXIF, ICC, JFIF, comments)
removed; one Display P3 source was converted to sRGB first. Post images are 1000 px on the long
side, card thumbnails 800x420, avatars 256x256. The post sizes in `world/world.mjs` match the
files. Together the 22 files are about 0.95 MB.

## Adding an image

1. Find a file on Wikimedia Commons (or through the Openverse API with `license=cc0,pdm`) and read
   its source page: every license listed there must be CC0 or public domain.
2. Look at the whole picture: no people, logos, brands, watermarks or text.
3. Crop, resize, re-encode and strip metadata to the sizes above, save it here as `<key>.jpg`,
   and add its entry to `manifest.json` (with the sha256 of the stored file).
4. Use the key in the world or a scene's `setup()` and run the unit tests.
