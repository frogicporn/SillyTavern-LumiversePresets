/**
 * Single owner of the extension-settings root. Every module gets the root
 * through here; modules may default their own sub-keys on the returned object
 * (lumia.js owns `.lumia`, index.js owns `.presets` entries).
 */
export function rootSettings(ctx, MODULE) {
    ctx.extensionSettings[MODULE] = ctx.extensionSettings[MODULE] || { presets: {} };
    return ctx.extensionSettings[MODULE];
}
