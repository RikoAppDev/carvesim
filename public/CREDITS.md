# Credits

## Resort data

Every resort carries the texts it needs in `meta.json` under `attribution`; the game shows them.

### Elevation

- Wengen, Verbier, St. Moritz: ©swisstopo (swissALTI3D, swissSURFACE3D Raster). Resampled, smoothed and graded. https://www.swisstopo.admin.ch
- Kitzbühel: Datenquelle: Land Tirol - data.tirol.gv.at. Terrain and surface model, licence CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Resampled, smoothed and graded.
- Jasná: Terrain and surface model: ÚGKK SR, DMR 5.0 and DMP 1.0, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), cropped and resampled. Zdroj produktov LLS: ÚGKK SR. https://www.geoportal.sk
- Horizon of all resorts: produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved. The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30. Whoever takes the horizon data from here is bound by the licence in `licences/copdem30.pdf`.

### Pistes, lifts, forests, buildings, places

© OpenStreetMap contributors. The data is available under the Open Database License (ODbL): https://www.openstreetmap.org/copyright

The piste, lift, forest and building data in `public/resorts/` is derived from OpenStreetMap and stays under the ODbL, see `public/resorts/LICENSE.md`.

## Skiers

`public/models/skier.bin` and `skier-*.png/jpg`. Clothing, boots, helmet, goggles, poles, bindings, skis, bibs, their graphics, the marks on them and all motion are own work; the marks are invented and belong to no brand.

- Body shape under the clothing, joint positions and the visible lower face: made with MPFB 2 (MakeHuman Community), base mesh and targets CC0 1.0. https://static.makehumancommunity.org/mpfb.html
- Skin colour of the face: "young_lightskinned_male" from the MakeHuman system assets, CC0 1.0. http://www.makehumancommunity.org

The face is a generated average and shows no real person.

## Typeface

Zjazd Sans (`public/fonts/zjazd-sans.woff2`) is a modified version of Encode Sans, © 2020 The Encode Project Authors, https://github.com/thundernixon/Encode-Sans. SIL Open Font License 1.1, full text in `public/fonts/zjazd-sans-OFL.txt`. Changes: Latin characters only, weights 400–800, widths 75–100 %, the tabular slash removed, renamed because "Encode Sans" is a reserved font name.

Icons, instrument pictures and diagrams of the interface are own work.

## Rocks and trees

`public/textures`: made from the Poly Haven models marble_cliff_03, rock_face_03 and fir_tree_01 (CC0 1.0, https://polyhaven.com).

## Lifts, buildings and race equipment

All models are own work, built in code. The sponsor names on banners are invented.

`public/models/props/kit_albedo.webp` and `kit_normal.webp` are packed from own procedural textures and from these Poly Haven textures (CC0 1.0, https://polyhaven.com), resized and recoloured: concrete_wall_008, wood_plank_wall, weathered_plank_siding, rustic_stone_wall, box_profile_metal_sheet, wood_shutter, roof_slates_02.

## Software

- Three.js, © three.js authors, MIT License. https://threejs.org
- MediaPipe Tasks Vision and the BlazePose GHUM pose landmarker (lite, `public/mediapipe/pose_landmarker_lite.task`), by Google, Apache License 2.0, text in `public/mediapipe/LICENSE`. Used only when the webcam control is on; the usage reports of the library are blocked.
