# Asset credits: render-props

## Leaf images from @dgreenheck/ez-tree (MIT, not CC0)

The leaf cards of eight tree species come from the `@dgreenheck/ez-tree` npm package (version 1.1.0, https://github.com/dgreenheck/ez-tree), under its MIT license. They are not CC0 and not from Poly Haven.

| Species | ez-tree leaf image |
| --- | --- |
| fir, pine, pinyon | `pine_color.png` |
| maple, oak | `oak_color.png` |
| alder, cottonwood, birch | `aspen_color.png` |
| shrub | `ash_color.png` |

The images are not copied into `public/assets`. The game reads them from the installed package at runtime, through the package's own module, when a hole with these species loads. It then recolors each one for its species. The MIT copyright notice is in the package's `LICENSE` file and must ship with any build that includes the package. It ships in `third-party-licenses.txt`, beside this file, with the notice for three.js.

The leaf cards for cedar, juniper, and sage, and the fern fronds, are painted in code (`src/render/props/foliage.ts`) and use no image.

## Poly Haven textures (CC0)

Every asset in this table is CC0 (public domain) from Poly Haven. No attribution is required; we credit the source anyway.
The table came from tools/fetch-assets.mjs and assets/manifests/render-props.json. The tool only rewrites a credits file that carries its stamp, and this one, edited by hand, does not, so it is left alone. Update the table by hand when the manifest changes.

| Asset | Source | License | Files |
| --- | --- | --- | --- |
| Pine Bark | https://polyhaven.com/a/pine_bark | CC0 1.0 | `props/bark/pine_albedo.jpg`, `props/bark/pine_normal.jpg`, `props/bark/pine_rough.jpg` |
| Japanese Cedar Bark | https://polyhaven.com/a/japanese_cedar_bark | CC0 1.0 | `props/bark/cedar_albedo.jpg`, `props/bark/cedar_normal.jpg`, `props/bark/cedar_rough.jpg` |
| Bark Brown 02 | https://polyhaven.com/a/bark_brown_02 | CC0 1.0 | `props/bark/brown_albedo.jpg`, `props/bark/brown_normal.jpg`, `props/bark/brown_rough.jpg` |
| Japanese Hackberry Bark | https://polyhaven.com/a/japanese_hackberry_bark | CC0 1.0 | `props/bark/smooth_albedo.jpg`, `props/bark/smooth_normal.jpg`, `props/bark/smooth_rough.jpg` |
| Mossy Rock | https://polyhaven.com/a/mossy_rock | CC0 1.0 | `props/rock/forest_albedo.jpg`, `props/rock/forest_normal.jpg`, `props/rock/forest_rough.jpg` |
| Rock Boulder Dry | https://polyhaven.com/a/rock_boulder_dry | CC0 1.0 | `props/rock/links_albedo.jpg`, `props/rock/links_normal.jpg`, `props/rock/links_rough.jpg` |
| Rock Boulder Cracked | https://polyhaven.com/a/rock_boulder_cracked | CC0 1.0 | `props/rock/desert_albedo.jpg`, `props/rock/desert_normal.jpg`, `props/rock/desert_rough.jpg` |
| Brushed Concrete  | https://polyhaven.com/a/brushed_concrete | CC0 1.0 | `props/concrete_albedo.jpg`, `props/concrete_normal.jpg`, `props/concrete_rough.jpg` |
| Weathered Planks | https://polyhaven.com/a/weathered_planks | CC0 1.0 | `props/wood_albedo.jpg`, `props/wood_normal.jpg`, `props/wood_rough.jpg` |
| Medieval Red Brick | https://polyhaven.com/a/medieval_red_brick | CC0 1.0 | `props/wall/brick_albedo.jpg`, `props/wall/brick_normal.jpg`, `props/wall/brick_rough.jpg` |
| Rock Wall 10 | https://polyhaven.com/a/rock_wall_10 | CC0 1.0 | `props/wall/stone_albedo.jpg`, `props/wall/stone_normal.jpg`, `props/wall/stone_rough.jpg` |
