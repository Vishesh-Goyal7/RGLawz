import React, { useEffect, useState } from "react";
import api from "../services/api";
import "../styles/HearingManagement.css";

const formatForDateInput = (dateString) => {
  if (!dateString) return "";
  const date = new Date(dateString);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const getTodayInIndia = () => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const today = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${today.year}-${today.month}-${today.day}`;
};

const HearingFormModal = ({ onClose, onSuccess, editingHearing, authHeaders }) => {
  const [formData, setFormData] = useState({
    caseId: "",
    hearingDate: "",
    appearedBy: "",
    hearingVerdict: "",
    nextHearingDate: "",
    hearingNotes: "",
    finalCaseStatus: "",
  });

  const [accessibleCases, setAccessibleCases] = useState([]);
  const [loading, setLoading] = useState(false);
  const [position, setPosition] = useState(null);
  const [positionError, setPositionError] = useState("");
  useEffect(() => {
    if (!editingHearing) return;
    let cancelled = false;
    setPosition(null);
    setPositionError("");
    const caseId = editingHearing.caseId?._id || editingHearing.caseId;
    api.get(`/hearings?caseId=${caseId}`, authHeaders).then((res) => {
      if (cancelled) return;
      const index = (res.data.data || []).findIndex((hearing) => hearing._id === editingHearing._id);
      if (index < 0) throw new Error("Hearing not found");
      setPosition(index);
    }).catch(() => { if (!cancelled) setPositionError("Could not load hearing permissions. Reopen this form to try again."); });
    return () => { cancelled = true; };
  // eslint-disable-next-line
  }, [editingHearing]);

  const [today, setToday] = useState(getTodayInIndia);
  useEffect(() => {
    const timer = setInterval(() => setToday(getTodayInIndia()), 1000);
    return () => clearInterval(timer);
  }, []);
  const originalDate = formatForDateInput(editingHearing?.hearingDate);
  const dateOnly = originalDate > today || formData.hearingDate > today;
  const isHead = !editingHearing || position === 0;
  const canEditDate = isHead;
  const canEditDetails = (!editingHearing || position !== null) && !dateOnly;
  const canEditNext = canEditDetails && (isHead || position === 1);


  useEffect(() => {
    fetchCases();
    // eslint-disable-next-line
  }, []);

  useEffect(() => {
    if (editingHearing) {
      setFormData({
        caseId: editingHearing.caseId?._id || "",
        hearingDate: editingHearing.hearingDate
          ? formatForDateInput(editingHearing.hearingDate)
          : "",
        appearedBy: editingHearing.appearedBy || "",
        hearingVerdict: editingHearing.hearingVerdict || "",
        nextHearingDate: editingHearing.nextHearingDate
          ? formatForDateInput(editingHearing.nextHearingDate)
          : "",
        hearingNotes: editingHearing.hearingNotes || "",
        finalCaseStatus: "",
      });
    }
  }, [editingHearing]);

  const fetchCases = async () => {
    try {
      const res = await api.get("/cases", authHeaders);
      setAccessibleCases(res.data.data || []);
    } catch (error) {
      console.error("Failed to fetch cases:", error);
    }
  };

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: value,
    }));
  };

  const buildPayload = () => {
    if (!editingHearing) return dateOnly
      ? { caseId: formData.caseId, hearingDate: formData.hearingDate }
      : { ...formData, nextHearingDate: formData.nextHearingDate || null };
    const payload = {};
    if (canEditDate && formData.hearingDate !== originalDate) payload.hearingDate = formData.hearingDate;
    if (canEditDetails) {
      for (const field of ["hearingVerdict", "hearingNotes", ...(isHead ? ["appearedBy"] : [])]) {
        if (formData[field] !== (editingHearing[field] || "")) payload[field] = formData[field];
      }
      if (canEditNext && formData.nextHearingDate !== formatForDateInput(editingHearing.nextHearingDate)) {
        payload.nextHearingDate = formData.nextHearingDate || null;
      }
      if (isHead && formData.finalCaseStatus) payload.finalCaseStatus = formData.finalCaseStatus;
    }
    return payload;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    try {
      setLoading(true);

      const payload = buildPayload();
      if ((!editingHearing || payload.nextHearingDate === null) && !dateOnly && !formData.nextHearingDate && !formData.finalCaseStatus) {
        alert("If no next hearing date is entered, select Decided or Settlement.");
        return;
      }

      if (editingHearing) {
        await api.put(
          `/hearings/${editingHearing._id}`,
          payload,
          authHeaders
        );
      } else {
        await api.post("/hearings", payload, authHeaders);
      }

      await onSuccess();
      onClose();
    } catch (error) {
      console.error("Failed to save hearing:", error);
      alert(error.response?.data?.message || "Failed to save hearing.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal-card large-modal">
        <div className="modal-header">
          <h3>{editingHearing ? "Update Hearing" : "Add First Hearing"}</h3>
          <button className="close-btn" onClick={onClose}>
            ×
          </button>
        </div>

        <form className="hearing-form-grid" onSubmit={handleSubmit}>
          {positionError && <p className="full-width" role="alert">{positionError}</p>}
          {editingHearing && position !== null && (
            <p className="full-width">
              {position === 0 ? "Head hearing: hearing date can be changed." : position === 1
                ? "Second hearing: only verdict, order and next hearing date can be changed."
                : "Older hearing: only verdict and order can be changed."}
            </p>
          )}
          {dateOnly && (
            <p className="full-width" role="status">
              Only the hearing date can be changed before the hearing day.
              Save a preponed date first; other details unlock on that date (India time).
            </p>
          )}
          <div className="form-group">
            <label>Case</label>
            <select
              name="caseId"
              value={formData.caseId}
              onChange={handleChange}
              required
              disabled={!!editingHearing}
            >
              <option value="">Select Case</option>
              {accessibleCases.map((item) => (
                <option key={item._id} value={item._id}>
                  {item.caseNumber} — {item.caseName}
                </option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label>Hearing Date</label>
            <input
              type="date"
              disabled={!canEditDate}
              name="hearingDate"
              value={formData.hearingDate}
              onChange={handleChange}
              required
            />
          </div>

          <div className="form-group">
            <label>Lawyer on Date</label>
            <input
              type="text"
              name="appearedBy"
              value={formData.appearedBy}
              onChange={handleChange}
              placeholder="Who handled this date?"
              required={false}
              disabled={!canEditDetails || !isHead}
            />
          </div>

          <div className="form-group">
            <label>Next Hearing Date</label>
            <input
              type="date"
              name="nextHearingDate"
              value={formData.nextHearingDate}
              onChange={handleChange}
              min={formData.hearingDate || undefined}
              disabled={!canEditNext}
            />
          </div>

          {!formData.nextHearingDate && (
            <div className="form-group">
              <label>Case Result</label>
              <select
                disabled={!canEditDetails || !isHead}
                name="finalCaseStatus"
                value={formData.finalCaseStatus}
                onChange={handleChange}
              >
                <option value="">Select Result</option>
                <option value="decided">Decided</option>
                <option value="settlement">Settlement</option>
              </select>
            </div>
          )}

          <div className="form-group full-width">
            <label>Verdict</label>
            <textarea
              disabled={!canEditDetails}
              name="hearingVerdict"
              value={formData.hearingVerdict}
              onChange={handleChange}
              rows="3"
            />
          </div>

          <div className="form-group full-width">
            <label>Procedural Order</label>
            <textarea
              disabled={!canEditDetails}
              name="hearingNotes"
              value={formData.hearingNotes}
              onChange={handleChange}
              rows="4"
            />
          </div>

          <div className="modal-actions full-width">
            <button type="button" className="secondary-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary-btn" disabled={loading || (!!editingHearing && position === null) || (dateOnly && !isHead)}>
              {loading
                ? "Saving..."
                : editingHearing
                ? "Update Hearing"
                : "Create First Hearing"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default HearingFormModal;