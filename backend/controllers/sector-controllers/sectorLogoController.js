"use strict";

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { validate: isUuid } = require("uuid");
const { SectorNode } = require("../../models");
const storage = require("../../services/fileStorage");

/*
 * Sector logos, shown at the top of the menu.
 * The sector admin changes their own sector's logo; the central admin (sector:update) any sector's.
 * Logos are not secret: they are served without sign-in so a plain <img> can load them.
 */

const MAX_BYTES = 1024 * 1024; // 1 MB

/** Image type from the file's first bytes (not from what the browser claims). SVG is not accepted. */
const imageType = (buf) => {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  return null;
};
const CONTENT_TYPE = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };

const canManageLogo = (req, sectorId) =>
  (req.scope.isCentral && req.user.permissions.includes("sector:update")) ||
  (sectorId === req.user.sector_node_id && req.user.roles.includes("sector_admin"));

const brandOf = (node) => ({
  sector_node_id: node.sector_node_id,
  name: node.name,
  name_am: node.name_am,
  logo_url: node.logo_url,
});

/** GET /sector-nodes/my-brand: the signed-in user's own sector, for the menu header. */
const getMyBrand = async (req, res) => {
  try {
    const node = req.user.sector_node_id && (await SectorNode.findByPk(req.user.sector_node_id));
    if (!node) return res.status(200).json({ success: true, data: null });
    return res.status(200).json({
      success: true,
      data: { ...brandOf(node), can_manage_logo: canManageLogo(req, node.sector_node_id) },
    });
  } catch (error) {
    console.error("Error fetching sector brand:", error);
    return res.status(500).json({ success: false, message: "Could not load the sector." });
  }
};

/** GET /sector-nodes/:id/logo (no sign-in). */
const getSectorLogo = async (req, res) => {
  try {
    const { id } = req.params;
    const node = isUuid(id) && (await SectorNode.findByPk(id, { attributes: ["sector_node_id", "logo_key"] }));
    if (!node?.logo_key || !storage.exists(node.logo_key)) return res.status(404).json({ success: false, message: "No logo." });

    const ext = path.extname(node.logo_key).slice(1);
    res.setHeader("Content-Type", CONTENT_TYPE[ext] || "application/octet-stream");
    res.setHeader("X-Content-Type-Options", "nosniff");
    // The URL changes with every upload (?v=), so it can be cached for long
    res.setHeader("Cache-Control", req.query.v ? "public, max-age=31536000, immutable" : "no-cache");
    fs.createReadStream(storage.absolutePath(node.logo_key)).pipe(res);
  } catch (error) {
    console.error("Error serving sector logo:", error);
    return res.status(500).json({ success: false, message: "Could not load the logo." });
  }
};

/** PUT /sector-nodes/:id/logo, body = the image itself (PNG, JPG or WebP, at most 1 MB). */
const uploadSectorLogo = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isUuid(id)) return res.status(400).json({ success: false, message: "Invalid sector ID." });
    if (!canManageLogo(req, id)) return res.status(403).json({ success: false, message: "You can't change this sector's logo." });

    const node = await SectorNode.findByPk(id);
    if (!node) return res.status(404).json({ success: false, message: "Sector not found." });

    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!buf.length) return res.status(400).json({ success: false, message: "Choose an image." });
    if (buf.length > MAX_BYTES) return res.status(413).json({ success: false, message: "The logo can be at most 1 MB." });
    const type = imageType(buf);
    if (!type) return res.status(400).json({ success: false, message: "Use a PNG, JPG or WebP image." });

    const key = `sector-logos/${id}-${Date.now()}.${type}`;
    const temp = path.join(storage.TMP, `logo-${id}-${Date.now()}`);
    await fsp.writeFile(temp, buf);
    await storage.put(temp, key);

    const old = node.logo_key;
    await node.update({ logo_key: key });
    if (old && old !== key) await storage.remove(old).catch(() => {});

    return res.status(200).json({ success: true, message: "Logo updated.", data: brandOf(node) });
  } catch (error) {
    console.error("Error uploading sector logo:", error);
    return res.status(500).json({ success: false, message: "Could not save the logo." });
  }
};

/** DELETE /sector-nodes/:id/logo: back to the ministry logo. */
const removeSectorLogo = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isUuid(id)) return res.status(400).json({ success: false, message: "Invalid sector ID." });
    if (!canManageLogo(req, id)) return res.status(403).json({ success: false, message: "You can't change this sector's logo." });

    const node = await SectorNode.findByPk(id);
    if (!node) return res.status(404).json({ success: false, message: "Sector not found." });

    const old = node.logo_key;
    if (old) {
      await node.update({ logo_key: null });
      await storage.remove(old).catch(() => {});
    }
    return res.status(200).json({ success: true, message: "Logo removed.", data: brandOf(node) });
  } catch (error) {
    console.error("Error removing sector logo:", error);
    return res.status(500).json({ success: false, message: "Could not remove the logo." });
  }
};

module.exports = { MAX_BYTES, getMyBrand, getSectorLogo, uploadSectorLogo, removeSectorLogo };
