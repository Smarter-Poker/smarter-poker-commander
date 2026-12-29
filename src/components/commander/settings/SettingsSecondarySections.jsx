import { useEffect, useState } from 'react';
import { Loader2, ChevronRight, X as XIcon, Shield, Send, Plus, Activity } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { apiData, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { FLOOR_ALERT_SWITCHES } from '../../../lib/commander/floorAttentionConfig';
import s from './SettingsPage.module.css';

const IANA_TIMEZONES = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Phoenix',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu',
  'America/Detroit',
  'America/Indiana/Indianapolis',
  'America/Boise',
  'America/Puerto_Rico',
];

const TIMEZONE_LABELS = {
  'America/New_York': 'Eastern Time',
  'America/Chicago': 'Central Time',
  'America/Denver': 'Mountain Time',
  'America/Phoenix': 'Arizona Time',
  'America/Los_Angeles': 'Pacific Time',
  'America/Anchorage': 'Alaska Time',
  'Pacific/Honolulu': 'Hawaii Time',
  'America/Detroit': 'Eastern Time, Michigan',
  'America/Indiana/Indianapolis': 'Eastern Time, Indiana',
  'America/Boise': 'Mountain Time, Idaho',
  'America/Puerto_Rico': 'Atlantic Time',
};

export function SettingsScheduleSection({
  SettingNumber,
  SettingToggle,
  canHardStop,
  controlsDisabled,
  handleChange,
  handleProfileChange,
  handleToggle,
  saving,
  settings,
  toggleSaving,
  venueProfile,
}) {
  return (
    <>
{/* P1 #2 & #3: Timezone, Business-Day Rollover & Hard-Stop Controls */}
            <section id="business-day" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <div>
                    <h2 className="font-semibold text-white">Time Zone &amp; Business Day</h2>
                    <p className="text-xs text-[#BDD0E2]">
                      {canHardStop
                        ? 'Control Overnight Reporting Cutoffs And Automated Room Hard-Stop'
                        : 'Control Venue Time Zone And Overnight Reporting Cutoffs'}
                    </p>
                  </div>
                </div>
              </div>
              <div className="divide-y divide-[#445E77]">
                <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <p className="font-medium text-white" id="venue-timezone-label">Venue Time Zone</p>
                    <p className="text-sm text-[#BDD0E2]" id="venue-timezone-hint">Used For Business Dates, Reports, And Close-Day Cutoffs</p>
                  </div>
                  <select
                    aria-labelledby="venue-timezone-label"
                    aria-describedby="venue-timezone-hint"
                    value={venueProfile.timezone}
                    onChange={(e) => handleProfileChange('timezone', e.target.value)}
                    disabled={controlsDisabled}
                    className="cmd-input text-sm sm:w-80 disabled:opacity-50"
                  >
                    {!IANA_TIMEZONES.includes(venueProfile.timezone) && venueProfile.timezone && (
                      <option value={venueProfile.timezone}>{venueProfile.timezone}</option>
                    )}
                    {IANA_TIMEZONES.map((tz) => (
                      <option key={tz} value={tz}>{TIMEZONE_LABELS[tz] ? `${TIMEZONE_LABELS[tz]} (${tz})` : tz}</option>
                    ))}
                  </select>
                </div>

                <SettingNumber
                  label="Business-Day Rollover Hour (0-12)"
                  description="Hour Overnight Poker Activity Rolls Into Next Business Day (4 = 4:00 AM)"
                  value={settings.business_day_rollover_hour}
                  onChange={(v) => handleChange('business_day_rollover_hour', v)}
                  min={0}
                  max={12}
                  disabled={controlsDisabled}
                />

                {canHardStop && (
                  <>
                    <SettingToggle
                      label="Hard-Stop Timer Enabled"
                      description="Trigger Automated End-Of-Night Room Hard-Stop Alert"
                      enabled={settings.hard_stop_enabled}
                      onChange={() => handleToggle('hard_stop_enabled')}
                      disabled={controlsDisabled || saving || toggleSaving}
                    />

                    <div className="p-4 flex items-center justify-between gap-4">
                      <div>
                        <p className="font-medium text-white" id="hard-stop-time-label">Hard-Stop Time</p>
                        <p className="text-sm text-[#BDD0E2]" id="hard-stop-time-hint">Local Time When Overnight Hard-Stop Triggers</p>
                      </div>
                      <input
                        type="time"
                        aria-labelledby="hard-stop-time-label"
                        aria-describedby="hard-stop-time-hint"
                        value={settings.hard_stop_time}
                        onChange={(e) => handleChange('hard_stop_time', e.target.value)}
                        disabled={controlsDisabled || !settings.hard_stop_enabled}
                        className="cmd-input w-36 text-center text-sm disabled:opacity-50"
                      />
                    </div>
                  </>
                )}
              </div>
            </section>


    </>
  );
}

export function SettingsAlertsSection({
  EmergencyKillSwitchPanel,
  PartnerWebhooksPanel,
  ScheduledReportsPanel,
  SettingNumber,
  SettingToggle,
  canManageSettings,
  controlsDisabled,
  handleChange,
  handleSendTestSms,
  handleToggle,
  savedSnapshot,
  saving,
  sendWeeklyReportNow,
  sendingTestSms,
  setTestSmsPhone,
  settings,
  testSmsPhone,
  toggleSaving,
  validation,
  venueId,
  weeklyResult,
  weeklySending,
}) {
  return (
    <>
{/* Notifications & P1 #4: Twilio Diagnostics, Cooldown, Templates & Test SMS */}
            <section id="notifications" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div>
                      <h2 className="font-semibold text-white">Text Messages &amp; Alerts</h2>
                      <p className="text-xs text-[#BDD0E2]">Seat Calls, Push Alerts, Cooldowns, And Message Templates</p>
                    </div>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-full text-xs font-semibold border whitespace-nowrap ${
                      settings.twilio_configured
                        ? 'bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/30'
                        : 'bg-[#1054AE]/10 text-[#F2F7FF] border-[#1054AE]/30'
                    }`}
                  >
                    {settings.twilio_configured ? 'Texting Connected' : 'Texting Not Connected'}
                  </span>
                </div>
              </div>
              <div className="divide-y divide-[#445E77]">
                <SettingToggle
                  label="SMS Notifications"
                  description="Send Text Messages When Calling Players"
                  enabled={settings.sms_notifications_enabled}
                  onChange={() => handleToggle('sms_notifications_enabled')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingToggle
                  label="Push Notifications"
                  description="Send App Notifications To Players"
                  enabled={settings.push_notifications_enabled}
                  onChange={() => handleToggle('push_notifications_enabled')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingToggle
                  label="Owner Email Reports"
                  description={settings.email_configured
                    ? 'Email Owners A Summary Every Monday And When The Day Is Closed'
                    : 'Email Is Not Connected Yet, So Nothing Will Be Sent'}
                  enabled={settings.owner_email_reports_enabled !== false}
                  onChange={() => handleToggle('owner_email_reports_enabled')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <div className="p-4">
                  <label htmlFor="owner-report-emails" className="block text-xs text-[#BDD0E2] mb-1">Also Send Owner Reports To (Up To 5 Emails, Separated By Commas)</label>
                  <input
                    id="owner-report-emails"
                    type="text"
                    inputMode="email"
                    value={settings.owner_report_emails_text || ''}
                    onChange={(e) => handleChange('owner_report_emails_text', e.target.value)}
                    disabled={controlsDisabled}
                    placeholder="partner@example.com"
                    aria-invalid={Boolean(validation.owner_report_emails_text)}
                    className="cmd-input w-full text-sm disabled:opacity-50"
                  />
                  {validation.owner_report_emails_text && <p className={s.fieldError}>{validation.owner_report_emails_text.text}</p>}
                  <button
                    type="button"
                    onClick={sendWeeklyReportNow}
                    disabled={controlsDisabled || weeklySending || !settings.email_configured}
                    className="cmd-btn cmd-btn-secondary mt-3 px-4 py-2 text-sm disabled:opacity-50"
                  >
                    {weeklySending ? 'Sending...' : "Send Last Week's Report Now"}
                  </button>
                  {weeklyResult && (
                    <p role="status" className={`mt-2 text-xs ${weeklyResult.ok ? 'text-[#F2F7FF]' : 'text-[#F87171]'}`}>{weeklyResult.text}</p>
                  )}
                </div>
                <ScheduledReportsPanel
                  value={settings.scheduled_reports}
                  savedValue={savedSnapshot.settings.scheduled_reports}
                  onChange={(v) => handleChange('scheduled_reports', v)}
                  disabled={controlsDisabled}
                  reportsOn={settings.owner_email_reports_enabled !== false}
                  emailConfigured={Boolean(settings.email_configured)}
                />
                <SettingNumber
                  label="SMS Cooldown (Minutes)"
                  description="Minimum Minutes Between Duplicate Alerts To The Same Player"
                  value={settings.sms_cooldown_minutes}
                  onChange={(v) => handleChange('sms_cooldown_minutes', v)}
                  min={1}
                  max={60}
                  disabled={controlsDisabled}
                />
                <div className="p-4 space-y-3">
                  <div>
                    <label htmlFor="sms-seat-call-template" className="block text-xs text-[#BDD0E2] mb-1">Seat Call SMS Template</label>
                    <textarea
                      id="sms-seat-call-template"
                      rows={3}
                      maxLength={480}
                      value={settings.sms_seat_call_template}
                      onChange={(e) => handleChange('sms_seat_call_template', e.target.value)}
                      disabled={controlsDisabled}
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label htmlFor="sms-timeout-template" className="block text-xs text-[#BDD0E2] mb-1">Call Timeout SMS Template</label>
                    <textarea
                      id="sms-timeout-template"
                      rows={3}
                      maxLength={480}
                      value={settings.sms_timeout_template}
                      onChange={(e) => handleChange('sms_timeout_template', e.target.value)}
                      disabled={controlsDisabled}
                      className="cmd-input w-full text-sm disabled:opacity-50"
                    />
                  </div>
                  {canManageSettings && (
                    <div className="pt-2 border-t border-[#445E77]">
                      <label htmlFor="test-sms-phone" className="block text-xs text-[#BDD0E2] mb-1.5">Send Test SMS</label>
                      {!settings.twilio_configured && (
                        <p className="mb-2 text-xs text-[#F2F7FF]">Text Messaging Is Not Connected For This Room Yet, So A Test Cannot Be Sent.</p>
                      )}
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="tel"
                          value={testSmsPhone}
                          onChange={(e) => setTestSmsPhone(e.target.value)}
                          placeholder="+1 (555) 555-5555"
                          id="test-sms-phone"
                          className="cmd-input flex-1 text-sm"
                        />
                        <SatinButton
                          variant="primary"
                          size="sm"
                          onClick={handleSendTestSms}
                          disabled={sendingTestSms || !testSmsPhone.trim() || !settings.twilio_configured}
                          className="min-h-[44px] px-4 text-sm font-semibold flex items-center justify-center gap-2"
                        >
                          {sendingTestSms ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                          Send Test SMS
                        </SatinButton>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {canManageSettings && PartnerWebhooksPanel && (
              <PartnerWebhooksPanel venueId={venueId} disabled={controlsDisabled} />
            )}

            {canManageSettings && EmergencyKillSwitchPanel && (
              <EmergencyKillSwitchPanel venueId={venueId} disabled={controlsDisabled} />
            )}

    </>
  );
}

export function SettingsFloorSection({
  AnnouncerClockSettingsPanel,
  onStreamDeckRotated,
  AppearanceThemePanel,
  FLOOR_PERMISSION_ROWS,
  FLOOR_ROLE_COLUMNS,
  MemberCardStickerPanel,
  SettingNumber,
  SettingToggle,
  SettingsTabletOpsPanel,
  addFloorCallType,
  canManageSettings,
  clearingPin,
  controlsDisabled,
  handleChange,
  handleClearKioskPin,
  handleToggle,
  hasKioskPin,
  hydrateFloorRolePermissions,
  lastLocalSubpanelSaveAtRef,
  newCallType,
  saving,
  setError,
  setNewCallType,
  setShowFloorReadiness,
  setSuccess,
  setTabletOps,
  settings,
  settingsLoaded,
  tabletOps,
  tabletOpsDirtyRef,
  toggleSaving,
  validation,
  venueId,
  venueProfile,
}) {
  return (
    <>
{/* Waitlist */}
            <section id="waitlist" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <h2 className="font-semibold text-white">Waitlist</h2>
                </div>
              </div>
              <div className="divide-y divide-[#445E77]">
                <SettingNumber
                  label="Call Timeout (Minutes)"
                  description="Time Player Has To Respond After Being Called"
                  value={settings.call_timeout_minutes}
                  onChange={(v) => handleChange('call_timeout_minutes', v)}
                  min={1}
                  max={60}
                  disabled={controlsDisabled}
                />
                <SettingNumber
                  label="Max Waitlist Size"
                  description="Maximum Players Per Waitlist"
                  value={settings.max_waitlist_size}
                  onChange={(v) => handleChange('max_waitlist_size', v)}
                  min={5}
                  max={500}
                  disabled={controlsDisabled}
                />
                <SettingNumber
                  label="Estimated Wait Per Player (Min)"
                  description="Used To Calculate Wait Times"
                  value={settings.default_wait_time_per_player}
                  onChange={(v) => handleChange('default_wait_time_per_player', v)}
                  min={1}
                  max={120}
                  disabled={controlsDisabled}
                />
              </div>
            </section>

            {/* Display */}
            <section id="display" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <h2 className="font-semibold text-white">Display</h2>
                </div>
              </div>
              <div className="divide-y divide-[#445E77]">
                <SettingToggle
                  label="Show Player Names"
                  description="Display Full Names On Public Screens"
                  enabled={settings.show_player_names_on_display}
                  onChange={() => handleToggle('show_player_names_on_display')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingNumber
                  label="Auto-Refresh Interval (Sec)"
                  description="How Often To Refresh Data"
                  value={settings.auto_refresh_interval}
                  onChange={(v) => handleChange('auto_refresh_interval', v)}
                  min={5}
                  max={300}
                  disabled={controlsDisabled}
                />
                <AppearanceThemePanel
                  themeConfig={settings.theme_config}
                  onChangeThemeConfig={(nextCfg) => handleChange('theme_config', nextCfg)}
                  disabled={controlsDisabled}
                  timeZone={venueProfile.timezone}
                />
                <MemberCardStickerPanel
                  settings={settings}
                  controlsDisabled={controlsDisabled}
                  venueName={venueProfile?.name}
                  onChange={handleChange}
                  onSuccess={(msg) => {
                    setSuccess(msg);
                    setTimeout(() => setSuccess(null), 3500);
                  }}
                  onError={setError}
                />
                <AnnouncerClockSettingsPanel
                  settings={settings}
                  controlsDisabled={controlsDisabled}
                  onChange={handleChange}
                  onError={setError}
                  onSuccess={(msg) => {
                    setSuccess(msg);
                    setTimeout(() => setSuccess(null), 3500);
                  }}
                  onStreamDeckRotated={onStreamDeckRotated}
                />
              </div>
            </section>

            {/* P1 #5: Kiosk Exit PIN, Floor Call Types & Per-Game Comp/Time Rate Overrides */}
            <section id="kiosk-floor" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex items-center gap-3">
                  <div>
                    <h2 className="font-semibold text-white">Kiosk Lock &amp; Floor Calls</h2>
                    <p className="text-xs text-[#BDD0E2]">Configure Kiosk Exit PIN And Custom Floor Call Categories</p>
                  </div>
                </div>
              </div>
              <div className="p-4 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div>
                    <label htmlFor="kiosk-exit-pin" className="font-medium text-white">Kiosk Exit PIN</label>
                    <p className="text-sm text-[#BDD0E2]">Staff Enter This To Leave Self-Service Check-In Mode On A Kiosk</p>
                    <p className={hasKioskPin ? s.fieldOk : 'mt-1 text-xs text-[#F2F7FF]'} data-kiosk-pin-state={hasKioskPin ? 'set' : 'none'}>
                      {hasKioskPin ? 'A PIN Is Set. It Is Never Shown. Type A New One To Replace It.' : 'No PIN Set. Any Manager Sign-In Unlocks The Kiosk.'}
                    </p>
                  </div>
                  <div className="shrink-0 sm:text-right">
                    <div className="flex items-center gap-2 sm:justify-end">
                      <input
                        id="kiosk-exit-pin"
                        type="password"
                        inputMode="numeric"
                        autoComplete="new-password"
                        maxLength={8}
                        value={settings.kiosk_exit_pin}
                        onChange={(e) => handleChange('kiosk_exit_pin', e.target.value.replace(/\D/g, '').slice(0, 8))}
                        disabled={controlsDisabled}
                        placeholder={hasKioskPin ? 'New PIN' : '4 To 8 Digits'}
                        aria-invalid={Boolean(validation.kiosk_exit_pin)}
                        className="cmd-input w-36 text-center text-sm disabled:opacity-50"
                      />
                      {hasKioskPin && canManageSettings && (
                        <button
                          type="button"
                          onClick={handleClearKioskPin}
                          disabled={clearingPin || !settingsLoaded}
                          className="cmd-btn cmd-btn-secondary min-h-[40px] px-3 text-xs font-semibold disabled:opacity-50"
                        >
                          {clearingPin ? 'Removing...' : 'Remove PIN'}
                        </button>
                      )}
                    </div>
                    {validation.kiosk_exit_pin && <p className={s.fieldError}>{validation.kiosk_exit_pin.text}</p>}
                  </div>
                </div>

                <div className="pt-4 border-t border-[#445E77]">
                  <p className="font-medium text-white mb-2">Floor Call Categories</p>
                  <div className="flex flex-wrap gap-2 mb-3">
                    {asArray(settings.floor_call_types).map((callType) => (
                      <span
                        key={callType}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-xs font-medium text-[#F2F7FF]"
                      >
                        {callType}
                        {canManageSettings && (
                          <button
                            type="button"
                            aria-label={`Remove ${callType}`}
                            onClick={() =>
                              handleChange(
                                'floor_call_types',
                                settings.floor_call_types.filter((t) => t !== callType)
                              )
                            }
                            className="text-[#9FB3C8] hover:text-[#EF4444]"
                          >
                            <XIcon className="w-3 h-3" />
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                  {canManageSettings && (
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newCallType}
                        onChange={(e) => setNewCallType(e.target.value)}
                        onKeyDown={(e) => {
                          // Enter adds the category, like the button (D-16).
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addFloorCallType();
                          }
                        }}
                        placeholder="Add Floor Call Category..."
                        className="cmd-input flex-1 text-sm"
                        aria-label="New Floor Call Category"
                        maxLength={40}
                      />
                      <SatinButton
                        variant="primary"
                        size="sm"
                        onClick={addFloorCallType}
                        className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
                      >
                        <Plus className="w-4 h-4" />
                        Add Category
                      </SatinButton>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Needs Attention alerts: which alert types the Tables & Floor launcher and Shift Handoff show */}
            <section id="floor-attention-alerts" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-semibold text-white">Needs Attention Alerts</h2>
                  <p className="text-xs text-[#BDD0E2]">Floor Calls, Dealer Coverage And Must-Move Are Always Shown</p>
                </div>
                <SatinButton
                  variant="secondary"
                  onClick={() => setShowFloorReadiness(true)}
                  disabled={!venueId}
                  style={{ minHeight: 44, padding: '0 14px', gap: 6, fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}
                >
                  <Activity className="w-4 h-4" aria-hidden="true" />
                  Test Floor Readiness
                </SatinButton>
              </div>
              <div className="divide-y divide-[#445E77]">
                {FLOOR_ALERT_SWITCHES.map((item) => (
                  <SettingToggle
                    key={item.key}
                    label={item.label}
                    description={item.description}
                    enabled={settings[item.key] !== false}
                    onChange={() => handleToggle(item.key)}
                    disabled={controlsDisabled || saving || toggleSaving}
                  />
                ))}
                <SettingToggle
                  label="Urgent Call Phone Alerts"
                  description="Push An Unclaimed Urgent Floor Call To On-Shift Floor Staff After 1 Minute And To Managers After 3"
                  enabled={settings.urgent_call_phone_alerts !== false}
                  onChange={() => handleToggle('urgent_call_phone_alerts')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingToggle
                  label="Text Feeder Players When A Main Seat Opens"
                  description={settings.twilio_configured
                    ? 'Adds A Text Player Key To The Feeder Move Alert. Staff Send Each Text And Make Each Move; Nothing Is Sent Or Moved Automatically'
                    : 'Text Messaging Is Not Connected Yet; Enable Once Twilio Is Connected'}
                  enabled={settings.feeder_move_text_enabled === true}
                  onChange={() => handleToggle('feeder_move_text_enabled')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingToggle
                  label="SMS Fallback On Escalation"
                  description={settings.twilio_configured
                    ? 'Send An SMS Alert To Escalation Staff If A 3-Minute Urgent Call Push Does Not Reach Anyone'
                    : 'Text Messaging Is Not Connected Yet; Enable Once Twilio Is Connected'}
                  enabled={settings.urgent_call_sms_fallback === true}
                  onChange={() => handleToggle('urgent_call_sms_fallback')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingToggle
                  label="Delegate Escalations To On-Duty Managers First"
                  description="Alert Clocked-In Managers First At 3 Minutes Before Escalating To Off-Shift Owners"
                  enabled={settings.urgent_call_owner_delegation !== false}
                  onChange={() => handleToggle('urgent_call_owner_delegation')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingToggle
                  label="Overdue Seat Hold & Meal Break Alerts"
                  description="Flag Away Seats And Meal Breaks In Needs Attention And Pit Boss Wallboard Past Their Limit"
                  enabled={settings.floor_alert_overdue_holds_enabled !== false}
                  onChange={() => handleToggle('floor_alert_overdue_holds_enabled')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingNumber
                  label="Seat Hold Alert Threshold (Minutes)"
                  description="Minutes Before An Away Or Held Seat Triggers An Overdue Alert (5 To 120)"
                  value={settings.seat_hold_alert_minutes}
                  onChange={(v) => handleChange('seat_hold_alert_minutes', v)}
                  min={5}
                  max={120}
                  disabled={controlsDisabled || settings.floor_alert_overdue_holds_enabled === false}
                />
                <SettingNumber
                  label="Meal Break Alert Threshold (Minutes)"
                  description="Minutes Before A Meal Break Triggers An Overdue Alert (10 To 180)"
                  value={settings.meal_break_alert_minutes}
                  onChange={(v) => handleChange('meal_break_alert_minutes', v)}
                  min={10}
                  max={180}
                  disabled={controlsDisabled || settings.floor_alert_overdue_holds_enabled === false}
                />
                <SettingToggle
                  label="Chip Runner SLA Overdue Alerts"
                  description="Flag Active Chip Fills Past The Runner SLA Target In Needs Attention And Runner Queue"
                  enabled={settings.floor_alert_runner_sla_enabled !== false}
                  onChange={() => handleToggle('floor_alert_runner_sla_enabled')}
                  disabled={controlsDisabled || saving || toggleSaving}
                />
                <SettingNumber
                  label="Runner SLA Alert Threshold (Minutes)"
                  description="Minutes Before An Undelivered Chip Fill Triggers An Overdue SLA Alert (1 To 30)"
                  value={settings.runner_sla_alert_minutes}
                  onChange={(v) => handleChange('runner_sla_alert_minutes', v)}
                  min={1}
                  max={30}
                  disabled={controlsDisabled || settings.floor_alert_runner_sla_enabled === false}
                />
              </div>
            </section>

            {/* Table Tablet Operations (lazy-loaded to keep Settings first-load JS flat) */}
            <SettingsTabletOpsPanel
                key={venueId}
                venueId={venueId}
                initialTabletOps={tabletOps}
                controlsDisabled={controlsDisabled}
                canManageSettings={canManageSettings}
                settingsLoaded={settingsLoaded}
                onDirtyChange={(dirty) => { tabletOpsDirtyRef.current = Boolean(dirty); }}
                onLocalSave={() => { lastLocalSubpanelSaveAtRef.current = Date.now(); }}
                onSaved={(nextOps) => {
                  lastLocalSubpanelSaveAtRef.current = Date.now();
                  setTabletOps(nextOps);
                  broadcastChange('settings');
                }}
              />

            {/* Floor Role Permissions matrix */}
            <section id="floor-role-permissions" className="cmd-panel scroll-mt-40">
              <div className="p-4 border-b border-[#445E77]">
                <h2 className="font-semibold text-white">Floor Role Permissions</h2>
                <p className="text-xs text-[#BDD0E2]">Choose Which Floor Actions Brush, Floor Lead, Dual-Rate And Manager Roles Can Perform</p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#445E77] bg-[#040D18]/70">
                      <th className="py-3 px-4 text-xs font-bold text-[#BDD0E2]">Action</th>
                      {FLOOR_ROLE_COLUMNS.map((col) => (
                        <th key={col.key} className="py-3 px-3 text-xs font-bold text-[#BDD0E2] text-center whitespace-nowrap">
                          {col.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2A4560]">
                    {FLOOR_PERMISSION_ROWS.map((row) => {
                      const matrix = hydrateFloorRolePermissions(settings.floor_role_permissions);
                      return (
                        <tr key={row.key}>
                          <td className="py-2.5 px-4 text-sm font-medium text-white whitespace-nowrap">{row.label}</td>
                          {FLOOR_ROLE_COLUMNS.map((col) => {
                            const isLocked = col.locked === true;
                            const checked = isLocked ? true : matrix[col.key]?.[row.key] === true;
                            return (
                              <td key={col.key} className="py-1.5 px-2 text-center">
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={checked}
                                  aria-label={`${col.label}: ${row.label}`}
                                  disabled={controlsDisabled || isLocked}
                                  onClick={() => {
                                    if (isLocked) return;
                                    const next = hydrateFloorRolePermissions(settings.floor_role_permissions);
                                    next[col.key] = { ...next[col.key], [row.key]: !checked };
                                    handleChange('floor_role_permissions', next);
                                  }}
                                  className={s.switch}
                                  style={{ margin: '0 auto' }}
                                >
                                  <span className={s.switchTrack} aria-hidden="true">
                                    <span className={s.switchThumb} />
                                  </span>
                                </button>
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
    </>
  );
}

export function SettingsSecuritySection({
  IdSecuritySettingsPanel,
  PartnerWebhooksPanel,
  EmergencyKillSwitchPanel,
  SettingNumber,
  SettingToggle,
  StaffTwoFactorPanel,
  canManageSettings,
  controlsDisabled,
  downloadingAuditPack,
  handleChange,
  handleDownloadRegulatoryAuditPack,
  handleToggle,
  hydrateDualApprovalThresholds,
  idSecurityConfig,
  idSecurityDirtyRef,
  lastLocalSubpanelSaveAtRef,
  router,
  saving,
  setIdSecurityConfig,
  settings,
  settingsLoaded,
  staff,
  toggleSaving,
  venueId,
}) {
  const [downloadingPosturePacket, setDownloadingPosturePacket] = useState(false);

  const handleDownloadCompliancePosturePacket = async () => {
    if (!venueId || downloadingPosturePacket) return;
    setDownloadingPosturePacket(true);
    try {
      const res = await commanderFetch(`/api/reports/compliance-posture-packet?venue_id=${encodeURIComponent(String(venueId))}`);
      const json = await readJson(res);
      if (apiFailed(res, json)) return;
      const packet = apiData(json);
      const blob = new Blob([JSON.stringify(packet, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `compliance-posture-packet-venue-${venueId}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      // ignore transient network failure
    } finally {
      setDownloadingPosturePacket(false);
    }
  };

  return (
    <>
            {/* Staff two-factor (2026-12-11): enrol an authenticator and confirm
                this sign-in; the cage and staff routes ask for it once their
                role's policy row is ON. */}
            <StaffTwoFactorPanel />
            {canManageSettings && (
              <IdSecuritySettingsPanel
                venueId={venueId}
                initialIdSecurity={idSecurityConfig}
                controlsDisabled={controlsDisabled}
                canManageSettings={canManageSettings}
                settingsLoaded={settingsLoaded}
                onDirtyChange={(dirty) => { idSecurityDirtyRef.current = Boolean(dirty); }}
                onLocalSave={() => { lastLocalSubpanelSaveAtRef.current = Date.now(); }}
                onSaved={(nextCfg) => {
                  lastLocalSubpanelSaveAtRef.current = Date.now();
                  setIdSecurityConfig(nextCfg);
                  broadcastChange('settings');
                }}
              />
            )}
{/* Security Gate Toggle (OWNER ONLY) */}
            {staff.role === 'owner' && (
              <section className="cmd-panel">
                <div className="p-4 border-b border-[#445E77]">
                  <div className="flex items-center gap-3">
                    <div>
                      <h2 className="font-semibold text-white">Security Gate</h2>
                      <p className="text-xs text-[#BDD0E2]">PIN Verification For Restricted Pages (Owner Only)</p>
                    </div>
                  </div>
                </div>
                <div className="divide-y divide-[#445E77]">
                  <SettingToggle
                    label="Require PIN For Sensitive Pages"
                    description="Staff, Settings, Analytics, Reports, Close Day, Exports"
                    enabled={settings.security_gate_enabled}
                    onChange={() => handleToggle('security_gate_enabled')}
                    disabled={!settingsLoaded || saving || toggleSaving}
                  />
                  {!settings.security_gate_enabled && (
                    <div className="px-4 py-3 bg-[#1054AE]/5">
                      <p className="text-xs text-[#F2F7FF]">
                        Security Gate Is Off - Restricted Pages Are Accessible Without PIN Verification
                      </p>
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Dual-Approval Thresholds & Tamper-Evident Audit Chain */}
            <section className="cmd-panel">
              <div className="p-4 border-b border-[#445E77]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div>
                      <h2 className="font-semibold text-white">Dual-Approval Thresholds &amp; Tamper-Evident Audit Chain</h2>
                      <p className="text-xs text-[#BDD0E2]">
                        Configure Dollar Thresholds Requiring Dual Staff Sign-Off And Export SHA-256 Regulatory Audit Packs
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <SatinButton
                      variant="primary"
                      size="sm"
                      disabled={downloadingAuditPack || !venueId}
                      onClick={handleDownloadRegulatoryAuditPack}
                      className="min-h-[44px] px-3.5 py-2 text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      {downloadingAuditPack ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F2F7FF]" aria-hidden="true" />
                      ) : (
                        <Shield className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                      )}
                      Download Regulatory Audit Pack
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      type="button"
                      data-testid="download-compliance-posture-packet"
                      disabled={downloadingPosturePacket || !venueId}
                      onClick={handleDownloadCompliancePosturePacket}
                      className="min-h-[44px] px-3.5 py-2 text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      {downloadingPosturePacket ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F2F7FF]" aria-hidden="true" />
                      ) : (
                        <Shield className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                      )}
                      Download Compliance Posture Packet
                    </SatinButton>
                  </div>
                </div>
              </div>
              <div className="divide-y divide-[#445E77]">
                {[
                  {
                    key: 'cage_fill_usd',
                    label: 'Cage Fill USD',
                    description: 'Minimum Chip Or Cash Fill Amount Requiring Dual Staff Authorization',
                    min: 0,
                    max: 1000000,
                    step: 50,
                  },
                  {
                    key: 'payout_usd',
                    label: 'Payout USD',
                    description: 'Minimum Cash-Out Or Tournament Payout Requiring Manager Co-Sign',
                    min: 0,
                    max: 1000000,
                    step: 100,
                  },
                  {
                    key: 'comp_award_usd',
                    label: 'Comp Award USD',
                    description: 'Minimum Manual Comp Award Requiring Supervisor Approval',
                    min: 0,
                    max: 100000,
                    step: 25,
                  },
                  {
                    key: 'void_adjustment_usd',
                    label: 'Void Adjustment USD',
                    description: 'Minimum Void, Refund, Or Manual Adjustment Requiring Dual Approval',
                    min: 0,
                    max: 1000000,
                    step: 25,
                  },
                  {
                    key: 'variance_tolerance_usd',
                    label: 'Variance Tolerance USD',
                    description: 'Maximum Cage Over/Short Variance Before Anomaly Radar Flags A Pattern',
                    min: 0,
                    max: 10000,
                    step: 5,
                  },
                ].map((field) => {
                  const thresholds = hydrateDualApprovalThresholds(settings.dual_approval_thresholds);
                  return (
                    <SettingNumber
                      key={field.key}
                      label={field.label}
                      description={field.description}
                      value={thresholds[field.key]}
                      min={field.min}
                      max={field.max}
                      step={field.step}
                      disabled={controlsDisabled}
                      onChange={(val) =>
                        handleChange('dual_approval_thresholds', {
                          ...thresholds,
                          [field.key]: val,
                        })
                      }
                    />
                  );
                })}
                <SettingNumber
                  label="Manager PIN Threshold For Card Time (Minutes)"
                  description="Manual Card Time Additions At Or Above This Limit Require A Manager PIN (15 To 14400)"
                  value={settings.manual_time_manager_threshold_minutes}
                  min={15}
                  max={14400}
                  step={15}
                  disabled={controlsDisabled}
                  onChange={(val) => handleChange('manual_time_manager_threshold_minutes', val)}
                />
                <div className="p-4 flex flex-wrap items-center justify-between gap-2 bg-[#040D18]/60">
                  <p className="text-xs text-[#BDD0E2]">
                    Audit Records Are Chained With SHA-256 Integrity Hashes For Gaming Commission Review.
                  </p>
                  <button
                    type="button"
                    onClick={() => router.push('/commander/reports/tax-compliance')}
                    className="text-xs font-bold text-[#F2F7FF] hover:text-white inline-flex items-center gap-1"
                  >
                    Open Tax &amp; Compliance Console <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </section>

            {canManageSettings && PartnerWebhooksPanel && (
              <PartnerWebhooksPanel venueId={venueId} disabled={controlsDisabled} />
            )}

            {canManageSettings && EmergencyKillSwitchPanel && (
              <EmergencyKillSwitchPanel venueId={venueId} disabled={controlsDisabled} />
            )}

    </>
  );
}

const SECTIONS = {
  schedule: SettingsScheduleSection,
  alerts: SettingsAlertsSection,
  floor: SettingsFloorSection,
  security: SettingsSecuritySection,
};

/** Scroll a legacy section link after this chunk and any nested panel arrive. */
function useDeferredSectionAnchor(section, active) {
  useEffect(() => {
    if (!active) return undefined;
    const panel = document.getElementById(`settings-panel-${section}`);
    if (!panel) return undefined;
    let observer;
    const followHash = () => {
      observer?.disconnect();
      const hash = window.location.hash.replace(/^#/, '');
      if (!hash || hash === section) return;
      const scroll = () => {
        const anchor = document.getElementById(hash);
        if (!anchor || !panel.contains(anchor)) return false;
        anchor.scrollIntoView({ block: 'start' });
        observer?.disconnect();
        return true;
      };
      if (scroll()) return;
      observer = new MutationObserver(scroll);
      observer.observe(panel, { childList: true, subtree: true });
    };
    followHash();
    window.addEventListener('hashchange', followHash);
    return () => {
      observer?.disconnect();
      window.removeEventListener('hashchange', followHash);
    };
  }, [section, active]);
}

export default function SettingsSecondarySections({ section, active, ...props }) {
  useDeferredSectionAnchor(section, active);
  const Section = SECTIONS[section];
  return <Section {...props} />;
}
