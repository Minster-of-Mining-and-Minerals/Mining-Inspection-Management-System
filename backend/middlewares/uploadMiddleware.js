const multer = require("multer");

const MAX_MB = 5;

/** Profile photo, kept in memory until its content is checked (attachmentController). */
const receive = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_MB * 1024 * 1024, files: 1 },
}).array("files", 1);

const uploadPhoto = (req, res, next) =>
  receive(req, res, (err) => {
    if (!err) return next();
    if (err.code === "LIMIT_FILE_SIZE") return res.status(413).json({ success: false, message: `The picture can be at most ${MAX_MB} MB.` });
    return res.status(400).json({ success: false, message: "Send one picture." });
  });

module.exports = uploadPhoto;
