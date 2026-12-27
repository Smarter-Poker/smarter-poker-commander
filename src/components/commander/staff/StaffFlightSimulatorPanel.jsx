/**
 * Role-Based Staff Flight-Simulator & Pre-Activation PIN Certification Panel (P2-19)
 *
 * Displays staff certification status (`training_only` badge vs `Certified` timestamp),
 * lets managers toggle Training-Only PIN Lockout on new hires, and launches the
 * interactive 5-scenario Flight-Simulator drill runner calling
 * `/api/commander/staff/training-certification`.
 */
import { useState, useEffect, useCallback } from 'react';
import { Shield, CheckCircle, AlertTriangle, Loader2, Play, X } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { REQUIRED_DRILL_COUNT } from '../../../lib/commander/trainingCertificationGate';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';

export default function StaffFlightSimulatorPanel({
  venueId,
  currentStaff,
  staffList = [],
  canManageStaff = false,
  onStaffUpdated = null,
  onNotify = null,
}) {
  const [activeDrillStaff, setActiveDrillStaff] = useState(null);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [progressData, setProgressData] = useState(null);
  const [loadingProgress, setLoadingProgress] = useState(false);
  const [selectedScenarioCode, setSelectedScenarioCode] = useState('');
  const [selectedChoice, setSelectedChoice] = useState(null);
  const [submittingDrill, setSubmittingDrill] = useState(false);
  const [togglingStaffId, setTogglingStaffId] = useState(null);
  const [drillFeedback, setDrillFeedback] = useState(null);

  const trainingOnlyStaff = (Array.isArray(staffList) ? staffList : []).filter(
    (s) => s && s.is_active !== false && s.training_only === true
  );
  const certifiedCount = (Array.isArray(staffList) ? staffList : []).filter(
    (s) => s && s.is_active !== false && !s.training_only && Boolean(s.training_certified_at)
  ).length;

  const loadDrillProgress = useCallback(async (staffMember) => {
    if (!staffMember?.id || !venueId) return;
    setLoadingProgress(true);
    setDrillFeedback(null);
    try {
      const res = await commanderFetch(
        `/api/commander/staff/training-certification?venue_id=${encodeURIComponent(venueId)}&staff_id=${encodeURIComponent(staffMember.id)}`
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const msg = apiError(res, json, 'Flight-Simulator Progress');
        if (onNotify) onNotify({ type: 'error', text: msg });
        return;
      }
      const d = apiData(json);
      setProgressData(d);
      const nextUnpassed = (d.scenarios || []).find((s) => !s.passed) || d.scenarios?.[0] || null;
      setSelectedScenarioCode(nextUnpassed ? nextUnpassed.code : '');
      setSelectedChoice(null);
    } catch {
      if (onNotify) onNotify({ type: 'error', text: 'Could Not Load Flight-Simulator Drills' });
    } finally {
      setLoadingProgress(false);
    }
  }, [venueId, onNotify]);

  useEffect(() => {
    if (activeDrillStaff) {
      loadDrillProgress(activeDrillStaff);
    } else {
      setProgressData(null);
      setSelectedScenarioCode('');
      setSelectedChoice(null);
      setDrillFeedback(null);
    }
  }, [activeDrillStaff, loadDrillProgress]);

  const handleToggleTrainingOnly = async (staffMember, nextVal) => {
    if (!staffMember?.id || togglingStaffId) return;
    setTogglingStaffId(staffMember.id);
    try {
      const res = await commanderFetch('/api/commander/staff/training-certification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          staff_id: staffMember.id,
          action: 'set_training_only',
          training_only: nextVal,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        if (onNotify) onNotify({ type: 'error', text: apiError(res, json, 'Training Mode Update') });
        return;
      }
      if (onNotify) {
        onNotify({
          type: 'success',
          text: nextVal
            ? `${staffMember.display_name || 'Staff'} Placed In Training-Only Flight-Simulator Mode`
            : `${staffMember.display_name || 'Staff'} Activated For Live Room Duty`,
        });
      }
      if (onStaffUpdated) onStaffUpdated();
    } catch {
      if (onNotify) onNotify({ type: 'error', text: 'Network Error Updating Training Mode' });
    } finally {
      setTogglingStaffId(null);
    }
  };

  const handleSubmitScenario = async () => {
    if (!activeDrillStaff?.id || !selectedScenarioCode || selectedChoice === null || submittingDrill) return;
    setSubmittingDrill(true);
    setDrillFeedback(null);
    try {
      const res = await commanderFetch('/api/commander/staff/training-certification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          staff_id: activeDrillStaff.id,
          scenario_code: selectedScenarioCode,
          selected_choice: selectedChoice,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setDrillFeedback({ passed: false, message: apiError(res, json, 'Drill Evaluation') });
        return;
      }
      const d = apiData(json);
      setProgressData((prev) => ({
        ...(prev || {}),
        ...d,
      }));
      if (d.passed) {
        const msg = d.newly_certified
          ? 'All 5 Flight-Simulator Drills Certified - Live Staff PIN Activated'
          : `Scenario Certified (${d.passed_count}/${REQUIRED_DRILL_COUNT} Complete)`;
        setDrillFeedback({ passed: true, message: msg });
        const nextUnpassed = (d.scenarios || []).find((s) => !s.passed);
        if (nextUnpassed) {
          setSelectedScenarioCode(nextUnpassed.code);
          setSelectedChoice(null);
        }
        if (d.newly_certified && onStaffUpdated) onStaffUpdated();
      } else {
        setDrillFeedback({
          passed: false,
          message: 'Incorrect Protocol Choice - Review Room Policy And Retry Scenario',
        });
      }
    } catch {
      setDrillFeedback({ passed: false, message: 'Network Error Submitting Flight-Simulator Drill' });
    } finally {
      setSubmittingDrill(false);
    }
  };

  const activeScenario = (progressData?.scenarios || []).find((s) => s.code === selectedScenarioCode) || null;
  const selfStaffRecord = (Array.isArray(staffList) ? staffList : []).find(
    (s) => s && String(s.id) === String(currentStaff?.id)
  ) || (currentStaff?.id ? currentStaff : null);

  return (
    <>
      <SatinPanel
        depth="raised"
        data-testid="staff-flight-simulator-panel"
        className="rounded-xl p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Shield className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-bold text-white">
                Staff Flight-Simulator &amp; Pre-Activation PIN Certification
              </h2>
              <p className="text-xs text-[#9FB3C8]">
                {trainingOnlyStaff.length > 0
                  ? `${trainingOnlyStaff.length} Staff In Training-Only Mode (Requires 5 Role Drills At >= 85% Before Live Actions)`
                  : `0 Pending Training-Only Locks · ${certifiedCount} Certified On Roster`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {Array.isArray(staffList) && staffList.filter((s) => s && s.is_active !== false).length > 0 && (
              <SatinButton
                type="button"
                variant="secondary"
                size="sm"
                aria-expanded={rosterOpen}
                data-testid="toggle-flight-simulator-roster"
                onClick={() => setRosterOpen((prev) => !prev)}
                className="min-h-[44px] px-3 py-2 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <span>{rosterOpen ? 'Hide Certification Roster' : 'Certification Roster'}</span>
              </SatinButton>
            )}
            {selfStaffRecord?.id && /^[0-9a-f-]{36}$/i.test(String(selfStaffRecord.id)) && (
              <SatinButton
                type="button"
                variant="secondary"
                size="sm"
                data-testid="launch-my-flight-simulator-btn"
                onClick={() => setActiveDrillStaff(selfStaffRecord)}
                className="min-h-[44px] px-3 py-2 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Launch Flight-Simulator</span>
              </SatinButton>
            )}
          </div>
        </div>

        {rosterOpen && Array.isArray(staffList) && staffList.filter((s) => s.is_active !== false).length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-1">
            {staffList
              .filter((s) => s && s.is_active !== false)
              .slice(0, 12)
              .map((member) => {
                const isTraining = member.training_only === true;
                return (
                  <SatinPanel
                    key={member.id}
                    depth="inset"
                    className="rounded-lg p-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-[#F2F7FF] truncate">
                        {member.display_name || 'Staff Member'}
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        {isTraining ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#FCA5A5]">
                            <AlertTriangle className="w-3 h-3 text-[#EF4444]" aria-hidden="true" />
                            Training-Only Lock
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#BDD0E2]">
                            <CheckCircle className="w-3 h-3 text-[#F2F7FF]" aria-hidden="true" />
                            {member.training_certified_at ? 'Certified PIN' : 'Live Active PIN'}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <SatinButton
                        type="button"
                        variant={isTraining ? 'primary' : 'secondary'}
                        size="sm"
                        data-testid={`launch-drills-${member.id}`}
                        onClick={() => setActiveDrillStaff(member)}
                        className="px-2.5 py-1.5 text-[11px] font-semibold"
                      >
                        Drills
                      </SatinButton>
                      {canManageStaff && (
                        <SatinButton
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={togglingStaffId === member.id}
                          onClick={() => handleToggleTrainingOnly(member, !isTraining)}
                          className="px-2 py-1.5 text-[11px] font-semibold text-[#BDD0E2]"
                        >
                          {isTraining ? 'Unlock' : 'Require'}
                        </SatinButton>
                      )}
                    </div>
                  </SatinPanel>
                );
              })}
          </div>
        )}
      </SatinPanel>

      {activeDrillStaff && (
        <SatinDialog
          id="staff-flight-simulator-dialog"
          open
          onDismiss={() => { if (!submittingDrill) setActiveDrillStaff(null); }}
          labelledBy="flight-sim-title"
          sheetClassName="w-full max-w-xl max-h-[90vh] overflow-y-auto p-0"
        >
          <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
            <div>
              <h2 id="flight-sim-title" className="text-base font-bold text-white">
                Flight-Simulator Drills - {activeDrillStaff.display_name || 'Staff'}
              </h2>
              <p className="text-xs text-[#9FB3C8]">
                Complete {REQUIRED_DRILL_COUNT} Role Scenarios At 85%+ To Activate Live Room PIN
              </p>
            </div>
            <SatinButton
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Close Flight-Simulator"
              onClick={() => setActiveDrillStaff(null)}
              className="min-h-[44px] min-w-[44px] p-2 justify-center"
            >
              <X className="w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
            </SatinButton>
          </div>

          <div className="p-4 space-y-4">
            {loadingProgress ? (
              <div className="py-8 flex items-center justify-center gap-2 text-sm text-[#BDD0E2]">
                <Loader2 className="w-5 h-5 animate-spin text-[#F2F7FF]" aria-hidden="true" />
                <span>Loading Role Scenarios...</span>
              </div>
            ) : progressData ? (
              <>
                <div className="flex items-center justify-between text-xs font-bold text-[#F2F7FF] bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2">
                  <span>Role Track: {String(progressData.role_track || '').toUpperCase()}</span>
                  <span>
                    {progressData.passed_count}/{REQUIRED_DRILL_COUNT} Certified
                    {progressData.training_only ? ' · Training-Only Active' : ' · Live PIN Active'}
                  </span>
                </div>

                {/* Scenario Selector Pills */}
                <div className="flex flex-wrap gap-1.5">
                  {(progressData.scenarios || []).map((sc, idx) => (
                    <SatinButton
                      key={sc.code}
                      type="button"
                      variant={selectedScenarioCode === sc.code ? 'primary' : 'secondary'}
                      size="sm"
                      onClick={() => {
                        setSelectedScenarioCode(sc.code);
                        setSelectedChoice(null);
                        setDrillFeedback(null);
                      }}
                      className="px-2.5 py-1.5 text-xs font-semibold inline-flex items-center gap-1"
                    >
                      <span>Drill {idx + 1}</span>
                      {sc.passed && <CheckCircle className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />}
                    </SatinButton>
                  ))}
                </div>

                {activeScenario && (
                  <SatinPanel depth="inset" className="rounded-xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-bold text-white">{activeScenario.title}</h3>
                      {activeScenario.passed && (
                        <span className="text-xs font-bold text-[#F2F7FF] bg-[#1054AE]/25 border border-[#1054AE]/50 px-2 py-0.5 rounded">
                          Passed ({activeScenario.best_score}%)
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#BDD0E2] leading-relaxed">{activeScenario.prompt}</p>

                    <div className="space-y-2">
                      {(activeScenario.choices || []).map((choiceText, idx) => (
                        <SatinButton
                          key={idx}
                          type="button"
                          variant={selectedChoice === idx ? 'primary' : 'secondary'}
                          onClick={() => setSelectedChoice(idx)}
                          className="w-full p-3 text-left text-xs font-semibold justify-start"
                        >
                          {choiceText}
                        </SatinButton>
                      ))}
                    </div>

                    {drillFeedback && (
                      <div
                        role="status"
                        className={`px-3 py-2 rounded-lg text-xs font-semibold border ${
                          drillFeedback.passed
                            ? 'bg-[#1054AE]/20 border-[#1054AE]/60 text-[#F2F7FF]'
                            : 'bg-[#EF4444]/15 border-[#EF4444]/50 text-[#FCA5A5]'
                        }`}
                      >
                        {drillFeedback.message}
                      </div>
                    )}

                    <SatinButton
                      type="button"
                      variant="primary"
                      disabled={selectedChoice === null || submittingDrill}
                      onClick={handleSubmitScenario}
                      className="w-full py-2.5 text-xs font-bold justify-center"
                    >
                      {submittingDrill ? 'Evaluating Drill...' : 'Certify Scenario Response'}
                    </SatinButton>
                  </SatinPanel>
                )}
              </>
            ) : null}
          </div>
        </SatinDialog>
      )}
    </>
  );
}
