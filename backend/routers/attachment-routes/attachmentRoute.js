const express = require("express");
const router = express.Router();

const uploadPhoto = require("../../middlewares/uploadMiddleware");
const {
  uploadFiles,
  getAllAttachments,
  deleteAttachment,
} = require("../../controllers/attachment-controller/attachmentController");
const { authenticateToken } = require("../../middlewares/authMiddleware");

router.post("/", authenticateToken, uploadPhoto, uploadFiles);

router.get("/", authenticateToken, getAllAttachments);

router.delete("/:attachment_id", authenticateToken, deleteAttachment);

module.exports = router;
