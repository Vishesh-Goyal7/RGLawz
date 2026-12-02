const mongoose = require("mongoose");
const Hearing = require("../models/Hearing");
const Case = require("../models/Case");

// Hearings are stored as calendar dates (UTC midnight); access unlocks on
// that calendar day in India, regardless of the server's local timezone.
const isFutureHearingDate = (value) => {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return false;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const today = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return date.toISOString().slice(0, 10) > `${today.year}-${today.month}-${today.day}`;
};

const futureHearingMessage = "Only the hearing date can be changed before the hearing day. Save the new date first; other details unlock on that date (India time).";

const buildChangeLog = (existingHearing, updates) => {
  const changes = [];

  Object.keys(updates).forEach((key) => {
    const oldValue = existingHearing[key];
    const newValue = updates[key];

    const oldSerialized = JSON.stringify(oldValue ?? null);
    const newSerialized = JSON.stringify(newValue ?? null);

    if (oldSerialized !== newSerialized) {
      changes.push({
        field: key,
        oldValue,
        newValue,
      });
    }
  });

  return changes;
};

// Returns the upcoming hearing (existing or newly created), or null if no nextHearingDate.
// Case summaries are recalculated from hearing dates after creating the next hearing.
const ensureUpcomingHearingExists = async (hearingDoc, userId) => {
  if (!hearingDoc.nextHearingDate || !hearingDoc.caseId) return null;

  const existingUpcoming = await Hearing.findOne({
    caseId: hearingDoc.caseId,
    hearingDate: hearingDoc.nextHearingDate,
    hearingStatus: "upcoming",
  });

  if (existingUpcoming) return existingUpcoming;

  const newHearing = await Hearing.create({
    caseId: hearingDoc.caseId,
    hearingDate: hearingDoc.nextHearingDate,
    appearedBy: "",
    hearingVerdict: "",
    hearingNotes: "",
    hearingStatus: "upcoming",
    nextHearingDate: null,
    createdBy: userId,
    updatedBy: userId,
    updateHistory: [],
  });

  return newHearing;
};

// Newest hearing is the case head. Each older node points to its successor.
const linkHearings = async (hearings) => {
  const operations = hearings.flatMap((hearing, index) => {
    const nextId = index > 0 ? hearings[index - 1]._id : null;
    return String(hearing.nextHearingId || "") === String(nextId || "") ? [] : [{
      updateOne: { filter: { _id: hearing._id }, update: { $set: { nextHearingId: nextId } } },
    }];
  });
  if (operations.length) await Hearing.bulkWrite(operations);
};

const updateLinkedDate = async (hearing, field, value, userId) => {
  await Hearing.findByIdAndUpdate(hearing._id, {
    $set: { [field]: value, updatedBy: userId },
    $push: { updateHistory: { updatedBy: userId, updatedAt: new Date(), changes: [
      { field, oldValue: hearing[field], newValue: value },
    ] } },
  }, { runValidators: true });
};

const syncCaseFromHearing = async (
  caseId,
  hearingDoc,
  userId,
  finalCaseStatus = null
) => {
  const caseToUpdate = await Case.findById(caseId);
  if (!caseToUpdate) return;

  // An edit does not determine the head: the most recent hearing date does.
  const hearings = await Hearing.find({ caseId }).sort({
    hearingDate: -1,
    createdAt: -1,
    _id: -1,
  });
  await linkHearings(hearings);
  const latest = hearings[0];
  if (!latest) return;
  const latestDone = hearings.find((hearing) => hearing.hearingStatus === "done");

  const caseUpdates = {
    latestHearingId: latest._id,
    updatedBy: userId,
    previousHearingDate: latestDone?.hearingDate || null,
    nextHearingDate: latest.hearingStatus === "upcoming"
      ? latest.hearingDate
      : latest.nextHearingDate || null,
  };

  // A historical correction must not close or reopen the current case.
  if (latest._id.toString() === hearingDoc._id.toString()) {
    if (caseUpdates.nextHearingDate) {
      caseUpdates.caseStatus = "active";
    } else if (finalCaseStatus) {
      caseUpdates.caseStatus = finalCaseStatus;
    }
  } else if (latest.hearingStatus === "upcoming" && hearingDoc.nextHearingDate) {
    // Completing the current hearing may have just generated this new head.
    const latestCompleted = latestDone?._id.toString() === hearingDoc._id.toString();
    if (latestCompleted) caseUpdates.caseStatus = "active";
  }

  const caseChanges = [];

  Object.keys(caseUpdates).forEach((field) => {
    const oldValue = caseToUpdate[field];
    const newValue = caseUpdates[field];

    const oldSerialized = JSON.stringify(oldValue ?? null);
    const newSerialized = JSON.stringify(newValue ?? null);

    if (oldSerialized !== newSerialized) {
      caseChanges.push({
        field,
        oldValue,
        newValue,
      });
    }
  });

  await Case.findByIdAndUpdate(
    caseId,
    {
      $set: caseUpdates,
      ...(caseChanges.length > 0
        ? {
            $push: {
              updateHistory: {
                updatedBy: userId,
                updatedAt: new Date(),
                changes: caseChanges,
              },
            },
          }
        : {}),
    },
    { new: true, runValidators: true }
  );
};

const createHearing = async (req, res) => {
  try {
    const {
      caseId,
      hearingDate,
      appearedBy,
      hearingVerdict,
      hearingNotes,
      nextHearingDate,
    } = req.body;

    if (!caseId || !hearingDate) {
      return res.status(400).json({
        success: false,
        message: "caseId and hearingDate are required.",
      });
    }

    if (!mongoose.Types.ObjectId.isValid(caseId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid case ID.",
      });
    }

    if (!Number.isFinite(new Date(hearingDate).getTime())) {
      return res.status(400).json({ success: false, message: "Invalid hearing date." });
    }
    if (isFutureHearingDate(hearingDate) && Object.keys(req.body).some(
      (field) => !["caseId", "hearingDate"].includes(field)
    )) {
      return res.status(403).json({ success: false, message: futureHearingMessage });
    }

    const linkedCase = await Case.findById(caseId);
    if (!linkedCase) {
      return res.status(404).json({
        success: false,
        message: "Linked case not found.",
      });
    }

    const existingHearings = await Hearing.countDocuments({ caseId });
    if (existingHearings > 0) {
      return res.status(400).json({
        success: false,
        message: "Only the first hearing can be created manually.",
      });
    }

    const hearing = await Hearing.create({
      caseId,
      hearingDate,
      appearedBy: appearedBy?.trim() || "",
      hearingVerdict: hearingVerdict?.trim() || "",
      hearingNotes: hearingNotes?.trim() || "",
      hearingStatus: nextHearingDate ? "done" : "upcoming",
      nextHearingDate: nextHearingDate || null,
      createdBy: req.user._id,
      updatedBy: req.user._id,
      updateHistory: [],
    });

    await ensureUpcomingHearingExists(hearing, req.user._id);
    await syncCaseFromHearing(caseId, hearing, req.user._id, null);

    const populatedHearing = await Hearing.findById(hearing._id)
      .populate("caseId")
      .populate("createdBy", "name email role")
      .populate("updatedBy", "name email role");

    return res.status(201).json({
      success: true,
      message: "First hearing created successfully.",
      data: populatedHearing,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Failed to create hearing.",
      error: error.message,
    });
  }
};

const getAllHearings = async (req, res) => {
  try {
    const { caseId } = req.query;

    const filter = {};
    if (caseId) filter.caseId = caseId;

    const hearings = await Hearing.find(filter)
      .populate("caseId")
      .populate("createdBy", "name email role")
      .populate("updatedBy", "name email role")
      .sort({ hearingDate: -1, createdAt: -1, _id: -1 });

    return res.status(200).json({
      success: true,
      count: hearings.length,
      message: "Hearings fetched successfully.",
      data: hearings,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Failed to fetch hearings.",
      error: error.message,
    });
  }
};

const getHearingById = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid hearing ID.",
      });
    }

    const hearing = await Hearing.findById(id)
      .populate("caseId")
      .populate("createdBy", "name email role")
      .populate("updatedBy", "name email role")
      .populate("updateHistory.updatedBy", "name email role");

    if (!hearing) {
      return res.status(404).json({
        success: false,
        message: "Hearing not found.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Hearing fetched successfully.",
      data: hearing,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Failed to fetch hearing.",
      error: error.message,
    });
  }
};

const updateHearing = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      hearingDate,
      appearedBy,
      hearingVerdict,
      hearingNotes,
      nextHearingDate,
      finalCaseStatus,
    } = req.body;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid hearing ID.",
      });
    }

    const existingHearing = await Hearing.findById(id);

    if (!existingHearing) {
      return res.status(404).json({
        success: false,
        message: "Hearing not found.",
      });
    }

    if (hearingDate !== undefined && !Number.isFinite(new Date(hearingDate).getTime())) {
      return res.status(400).json({ success: false, message: "Invalid hearing date." });
    }

    const chain = await Hearing.find({ caseId: existingHearing.caseId }).sort({ hearingDate: -1, createdAt: -1, _id: -1 });
    const position = chain.findIndex((hearing) => String(hearing._id) === String(existingHearing._id));
    const isHead = position === 0;
    const isSecond = position === 1;
    const allowed = isHead
      ? ["hearingDate", "appearedBy", "hearingVerdict", "hearingNotes", "nextHearingDate", "finalCaseStatus"]
      : isSecond ? ["hearingVerdict", "hearingNotes", "nextHearingDate"] : ["hearingVerdict", "hearingNotes"];
    if (Object.keys(req.body).some((field) => !allowed.includes(field))) {
      return res.status(403).json({ success: false, message: isSecond
        ? "Only verdict, order and next hearing date can be edited on the second hearing."
        : "Only verdict and order can be edited on older hearings." });
    }
    if (isHead && hearingDate !== undefined && chain[1] && new Date(hearingDate) <= new Date(chain[1].hearingDate)) {
      return res.status(400).json({ success: false, message: "The head hearing date must be after the second hearing date." });
    }
    if (nextHearingDate !== undefined && (isSecond || nextHearingDate)) {
      if (!nextHearingDate || !Number.isFinite(new Date(nextHearingDate).getTime()) ||
          new Date(nextHearingDate) <= new Date(hearingDate ?? existingHearing.hearingDate)) {
        return res.status(400).json({ success: false, message: "Next hearing date must be after this hearing date." });
      }
    }

    // Check both saved and proposed dates. Moving a future hearing to today
    // must be saved on its own before recording the hearing's outcome.
    const dateOnly = isFutureHearingDate(existingHearing.hearingDate) ||
      isFutureHearingDate(hearingDate ?? existingHearing.hearingDate);
    if (dateOnly && Object.keys(req.body).some((field) => field !== "hearingDate")) {
      return res.status(403).json({ success: false, message: futureHearingMessage });
    }

    const effectiveNextHearingDate = nextHearingDate === undefined
      ? existingHearing.nextHearingDate
      : nextHearingDate;
    const completingHearing = isHead && (nextHearingDate !== undefined || finalCaseStatus !== undefined);

    if (completingHearing && !effectiveNextHearingDate && !finalCaseStatus) {
      return res.status(400).json({
        success: false,
        message:
          "If no next hearing date is provided, you must mark the case as decided or settlement.",
      });
    }

    if (
      completingHearing && !effectiveNextHearingDate &&
      !["decided", "settlement"].includes(finalCaseStatus)
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Final case status must be either decided or settlement when next hearing date is not provided.",
      });
    }

    const updates = {
      hearingDate: hearingDate ?? existingHearing.hearingDate,
      appearedBy:
        appearedBy !== undefined
          ? appearedBy?.trim() || ""
          : existingHearing.appearedBy,
      hearingVerdict:
        hearingVerdict !== undefined
          ? hearingVerdict?.trim() || ""
          : existingHearing.hearingVerdict,
      hearingNotes:
        hearingNotes !== undefined
          ? hearingNotes?.trim() || ""
          : existingHearing.hearingNotes,
      nextHearingDate: effectiveNextHearingDate || null,
      hearingStatus: completingHearing ? "done" : existingHearing.hearingStatus,
      updatedBy: req.user._id,
    };

    const changes = buildChangeLog(existingHearing.toObject(), updates);

    const updatedHearing = await Hearing.findByIdAndUpdate(
      id,
      {
        $set: updates,
        ...(changes.length > 0
          ? {
              $push: {
                updateHistory: {
                  updatedBy: req.user._id,
                  updatedAt: new Date(),
                  changes,
                },
              },
            }
          : {}),
      },
      { new: true, runValidators: true }
    )
      .populate("caseId")
      .populate("createdBy", "name email role")
      .populate("updatedBy", "name email role")
      .populate("updateHistory.updatedBy", "name email role");

    const caseId = updatedHearing.caseId._id;
    if (isHead && chain[1] && new Date(existingHearing.hearingDate).getTime() !== new Date(updatedHearing.hearingDate).getTime()) {
      await updateLinkedDate(chain[1], "nextHearingDate", updatedHearing.hearingDate, req.user._id);
    }
    if (isSecond && nextHearingDate !== undefined &&
        new Date(nextHearingDate).getTime() !== new Date(chain[0].hearingDate).getTime()) {
      // Correct the existing successor instead of creating a duplicate head.
      await updateLinkedDate(chain[0], "hearingDate", new Date(nextHearingDate), req.user._id);
    }

    const latest = await Hearing.findOne({ caseId }).sort({
      hearingDate: -1,
      createdAt: -1,
      _id: -1,
    });

    // Only the chronologically newest hearing can advance the schedule.
    if (completingHearing && latest?._id.toString() === updatedHearing._id.toString()) {
      await ensureUpcomingHearingExists(updatedHearing, req.user._id);
    }

    await syncCaseFromHearing(
      caseId,
      updatedHearing,
      req.user._id,
      updates.nextHearingDate ? null : finalCaseStatus
    );

    return res.status(200).json({
      success: true,
      message: "Hearing updated successfully.",
      data: updatedHearing,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Failed to update hearing.",
      error: error.message,
    });
  }
};

const deleteHearing = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid hearing ID.",
      });
    }

    const hearing = await Hearing.findById(id);

    if (!hearing) {
      return res.status(404).json({
        success: false,
        message: "Hearing not found.",
      });
    }

    const caseId = hearing.caseId;

    if (hearing.hearingStatus === "upcoming") {
      // Clear nextHearingDate on the parent "done" hearing that pointed to this one
      await Hearing.updateOne(
        { caseId, nextHearingDate: hearing.hearingDate, hearingStatus: "done" },
        { $set: { nextHearingDate: null } }
      );
    } else if (hearing.hearingStatus === "done" && hearing.nextHearingDate) {
      // Cascade-delete the linked upcoming hearing
      await Hearing.deleteOne({
        caseId,
        hearingDate: hearing.nextHearingDate,
        hearingStatus: "upcoming",
      });
    }

    await Hearing.findByIdAndDelete(id);

    // Re-sync the case from remaining hearings
    const remaining = await Hearing.find({ caseId }).sort({ hearingDate: -1, createdAt: -1, _id: -1 });
    await linkHearings(remaining);

    if (remaining.length === 0) {
      await Case.findByIdAndUpdate(caseId, {
        $set: {
          latestHearingId: null,
          nextHearingDate: null,
          previousHearingDate: null,
          updatedBy: req.user._id,
        },
      });
    } else {
      const upcomingHearing = remaining.find((h) => h.hearingStatus === "upcoming");
      const latestDone     = remaining.find((h) => h.hearingStatus === "done");
      const newLatest      = upcomingHearing || latestDone || remaining[0];

      await Case.findByIdAndUpdate(caseId, {
        $set: {
          latestHearingId:    newLatest._id,
          nextHearingDate:    upcomingHearing ? upcomingHearing.hearingDate : null,
          previousHearingDate: latestDone ? latestDone.hearingDate : null,
          updatedBy: req.user._id,
        },
      });
    }

    return res.status(200).json({
      success: true,
      message: "Hearing deleted successfully.",
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Failed to delete hearing.",
      error: error.message,
    });
  }
};

module.exports = {
  createHearing,
  getAllHearings,
  getHearingById,
  updateHearing,
  deleteHearing,
};