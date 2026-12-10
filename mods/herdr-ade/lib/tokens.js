// One UI scale for every herdr-ade surface. Herdr cannot import across mod
// folders, so the shell mods mirror these values by hand.
// Type: four steps, no half pixels. Meta labels, rows/body, primary controls,
// and titles. The code editor keeps settings().font_size instead.
export const type = { meta: 11, body: 12, primary: 13, title: 15 };
// Spacing grid for inner padding and gaps.
export const space = { xs: 2, sm: 4, md: 6, lg: 8, xl: 12, xxl: 16 };
// Radius: tiny controls (badges, checkboxes), buttons/rows/inputs, containers.
export const radius = { tiny: 4, control: 6, container: 8 };
// Icons: inline with text, and in headers.
export const iconSize = { inline: 14, header: 16 };
