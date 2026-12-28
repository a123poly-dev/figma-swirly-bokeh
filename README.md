# Swirly Bokeh: Vintage Lens (Figma shader)

**[Figma Community page →](https://www.figma.com/community/shader/1719489572430846109)**

![Swirly Bokeh: vintage lens blur for Figma](assets/cover.png)

A Figma shader effect inspired by the Helios 44M, a Soviet lens known for its swirly background.
The swirl is an optical flaw, and that is why photographers love it. The shader recreates it by tracing rays through a lens with aberrations.

## Use

1. Select a photo and add the effect.
2. Drag the oval onto your subject. It stays sharp. Turn on **Show area** to see the edges.
3. Pick a lens: **Swirl**, **Bubbles** or **Shells**.
4. Set **Blur**, then **Swirl**. Go above 100% for a stronger spin.
5. Raise **Highlights** to make small lights glow.

It is made for photos. Text and shapes on a transparent background keep a sharp edge with a halo around it.

![The three lenses: Swirl, Bubbles and Shells](assets/lenses.png)

![Swirl at 100%, 175% and 250%](assets/swirl.png)

## Controls

| Control | What it does |
| --- | --- |
| Lens | Shape of the blur: Swirl (classic), Bubbles, Shells |
| Blur | Blur size, 0–10% of the layer's smaller side |
| Swirl | How strongly the blur bends around the center, 0–250% |
| Highlights | Brightness of small lights |
| Bubble edge | Brighter rim on the blur circles |
| Color fringe | Warm and cold color edges |
| Sharp area | Oval, or None to blur everything |
| Oval, Oval width | Position, size, angle and proportions of the sharp area |
| Falloff | How gradually the blur starts |
| Show area | Guide: solid line is the sharp area, dashed line is full blur |
| Swirl center | The point the background spins around |

## How it works

All the code is in [main.ts](main.ts), WebGPU with WGSL shaders:

1. **Light.** The image is converted to linear light, and bright spots are pushed above white.
2. **Downsample.** Smaller copies of the image keep the blur smooth.
3. **Lens.** 160 rays per pixel go through a simulated lens with defocus, spherical aberration, coma and vignetting. Vignetting cuts the blur circles into "cat's eyes" near the edges, and together they form the swirl.

`features.json` is the shader manifest from Figma.

## Credits

- [Helios 44-2/4 modding](https://www.reddit.com/r/VintageLenses/comments/1na76d0/helios_44_2_4_modding/?show=original), an article about modified lenses that inspired Bubbles and Shells.

Made with AI and a bit of physics. Not affiliated with the makers of Helios lenses.
