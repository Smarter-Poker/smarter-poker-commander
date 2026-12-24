import React from 'react';

export default function PnmDirectoryFieldsSection({
  venueProfile,
  handleProfileChange,
  controlsDisabled,
}) {
  return (
    <>
      <div>
        <label htmlFor="venue-hours-weekday" className="block text-xs text-[#BDD0E2] mb-1">Weekday Hours</label>
        <input
          id="venue-hours-weekday"
          type="text"
          maxLength={50}
          value={venueProfile.hours_weekday}
          onChange={(e) => handleProfileChange('hours_weekday', e.target.value)}
          disabled={controlsDisabled}
          placeholder="Mon-Thu 10:00 AM - 2:00 AM"
          className="cmd-input w-full text-sm disabled:opacity-50"
        />
      </div>
      <div>
        <label htmlFor="venue-hours-weekend" className="block text-xs text-[#BDD0E2] mb-1">Weekend Hours</label>
        <input
          id="venue-hours-weekend"
          type="text"
          maxLength={50}
          value={venueProfile.hours_weekend}
          onChange={(e) => handleProfileChange('hours_weekend', e.target.value)}
          disabled={controlsDisabled}
          placeholder="Fri-Sun 24 Hours"
          className="cmd-input w-full text-sm disabled:opacity-50"
        />
      </div>
      <div>
        <label htmlFor="venue-poker-tables" className="block text-xs text-[#BDD0E2] mb-1">Poker Tables</label>
        <input
          id="venue-poker-tables"
          type="number"
          min={0}
          max={500}
          value={venueProfile.poker_tables}
          onChange={(e) => handleProfileChange('poker_tables', e.target.value)}
          disabled={controlsDisabled}
          placeholder="24"
          className="cmd-input w-full text-sm disabled:opacity-50"
        />
      </div>
      <div>
        <label htmlFor="venue-tagline" className="block text-xs text-[#BDD0E2] mb-1">Tagline</label>
        <input
          id="venue-tagline"
          type="text"
          maxLength={160}
          value={venueProfile.tagline}
          onChange={(e) => handleProfileChange('tagline', e.target.value)}
          disabled={controlsDisabled}
          placeholder="Premier Poker Room & Daily Tournaments"
          className="cmd-input w-full text-sm disabled:opacity-50"
        />
      </div>
      <div>
        <label htmlFor="venue-games-offered" className="block text-xs text-[#BDD0E2] mb-1">Games Offered</label>
        <input
          id="venue-games-offered"
          type="text"
          value={venueProfile.games_offered}
          onChange={(e) => handleProfileChange('games_offered', e.target.value)}
          disabled={controlsDisabled}
          placeholder="NLH, PLO, Big O, Mixed"
          className="cmd-input w-full text-sm disabled:opacity-50"
        />
      </div>
      <div>
        <label htmlFor="venue-stakes-cash" className="block text-xs text-[#BDD0E2] mb-1">Cash Stakes</label>
        <input
          id="venue-stakes-cash"
          type="text"
          value={venueProfile.stakes_cash}
          onChange={(e) => handleProfileChange('stakes_cash', e.target.value)}
          disabled={controlsDisabled}
          placeholder="1/2, 1/3, 2/5, 5/10"
          className="cmd-input w-full text-sm disabled:opacity-50"
        />
      </div>
      <div className="sm:col-span-2">
        <label htmlFor="venue-about" className="block text-xs text-[#BDD0E2] mb-1">Room Bio</label>
        <textarea
          id="venue-about"
          rows={3}
          maxLength={2000}
          value={venueProfile.about}
          onChange={(e) => handleProfileChange('about', e.target.value)}
          disabled={controlsDisabled}
          placeholder="Describe Your Poker Room, Amenities, And Weekly Highlights For Poker Near Me"
          className="cmd-input w-full text-sm disabled:opacity-50"
        />
      </div>
    </>
  );
}
