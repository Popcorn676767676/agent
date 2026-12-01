# Visual implementation

All eight original references were opened and inspected. The initial implementation used the dark studio layout. The owner's subsequent request makes the pastel direction mandatory everywhere: warm ivory canvas, white panels and fields, lavender borders and selections, soft lime calls to action, plum typography and pale lavender modal backdrops. The dark theme and theme switch were removed. Global color tokens also cover dialogs, errors, wallet controls, status badges and browser form controls.

The project is named LOOPI, as explicitly requested by the owner after the initial reference-based implementation. Real responsive components reconstruct the identity / plan / review hierarchy. Source screenshots are not used as interface backgrounds. Peach and mint are visual variants of the supplied lavender artwork. The lime character now uses `public/assets/lime-light.png`, a transparent derivative with plum eyes; the original image is preserved. No screen/multiply blending is needed to hide an opaque background. Fontsource bundles DM Sans Variable and Space Mono locally.

The reference's free-text trading command, DCA and Buy the dip labels were intentionally adapted to the actual brief: five exact plan names and structured settings only. Profile description text is accompanied by an explicit metadata-only notice. Invented performance, sample historical trades and fictitious balances were omitted.

Desktop and mobile screens were rendered with Playwright and inspected, including the light studio, review, agent detail and wallet/permissions dialog. The layout stacks on mobile, uses native dialog focus containment, visible keyboard focus, semantic inputs and accessible action names, and respects reduced motion. Screenshots are generated under `test-results/`; test output is ignored by Git.

## Light avatar asset

Saved project path: `public/assets/lime-light.png`. Method: built-in imagegen edit, transparent-background output. Input: `public/assets/lime.png`. The resulting PNG has an alpha channel; corner alpha was verified as zero. This is a static design asset, not an inference dependency in the application.

Prompt used (project-name reference normalized to the current LOOPI branding):

> Use case: background-extraction. Edit target: provided existing LOOPI lime mascot. Remove the entire nearly black square background and make it truly transparent with clean alpha edges and no dark fringe. Preserve the lime 3D rounded-square robot head, antenna, exact proportions and pose, glossy soft material and lighting. For the all-light UI, recolor only the two black eye insets to muted medium plum (#695879) with soft highlights, preserving their shape. No black background, no added objects, no text, no ground plane, no checkerboard painted into pixels. Center the full character including antenna within a square transparent canvas, suitable as both a logo avatar and hero image. Save the PNG asset.
