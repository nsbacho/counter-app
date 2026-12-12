# Counter App: Planning Doc

Status: agreed plan, not yet built.
Last updated: 2026-12-12

## Purpose

Track how many push-ups and squats I do every day, see totals across days, weeks, months and years, and look at the data in charts.

Items marked **(default)** were not specified and were chosen as sensible defaults. They are open to change.

## Requirements (from Nick)

- Enter a number of reps to add to the running total.
- Record the date and time of each entry.
- Show daily, weekly, monthly, yearly and all-time counts.
- Offer more detailed analysis with graphs and charts.
- Add, edit and delete the activities being tracked.

## Decisions

| Topic | Decision |
|---|---|
| Platform | iPhone web app, saved to the home screen |
| Data | Stays on one device for now; backup and export supported |
| Quick buttons | A per-activity setting, choosing one of three sets (see below) |
| Week start | Monday, changeable in Settings |
| Goals, streaks, reminders | Not now; may be added later |
| Removing an activity | The app asks each time whether to archive or delete its data |
| Users | Just me for now; may expand later |
| Analysis | Calendar heatmap, trend line, and push-ups vs squats comparison in the prototype |

## Platform and storage

- A Progressive Web App (PWA) that can be added to the iPhone home screen and runs full screen.
- Works offline (service worker caches the app).
- Data is stored in the browser on the phone (IndexedDB) **(default)**.
- Export to CSV and JSON; restore from a JSON backup.
- The data model is designed so that sync across devices and multiple users can be added later without a rewrite (for example, IDs on every record and a user field reserved for later) **(default)**.

## Activities

- Starts with two activities: Push-ups and Squats **(default)**.
- Add, rename and reorder activities **(default: reorder)**.
- Each activity has a quick-button setting with one of three sets, each with a Custom option:
  - 1, 2, 3, 4, 5, Custom
  - 5, 10, 15, 20, 25, Custom
  - 10, 20, 30, 40, 50, Custom
- When removing an activity, the app asks:
  - **Archive**: hide the activity but keep its history; it can be restored later.
  - **Delete**: permanently remove the activity and all its entries (with a confirmation).

## Logging

- Tap a quick button, or tap Custom and type a number.
- Each entry records the amount, the activity, and the date and time.
- A short undo is offered right after each tap **(default)**.
- From an activity's history list, entries can be edited, deleted, or added with a past date and time (backdated) **(default)**.

## Totals

For each activity, show:

- Today
- This week
- This month
- This year
- All time

Rules:

- Weeks start on Monday by default; changeable in Settings.
- A day runs midnight to midnight in the phone's local time zone **(default)**.

## Analysis (prototype)

1. **Calendar heatmap** of daily reps, per activity.
2. **Trend line** of reps by day, week or month, with a moving average.
3. **Push-ups vs squats** side by side (comparison chart).

Further chart types can be decided later.

## Screens

1. **Home**: a card per activity showing today / week / month / year / all-time totals, plus that activity's quick buttons.
2. **Activity detail**: history list of entries with edit, delete and backdate.
3. **Analysis**: the heatmap, trend line and comparison charts.
4. **Settings**: manage activities (add, rename, reorder, quick-button set, archive or delete, restore archived), week start day, export and import.

## Data model (sketch) **(default)**

- **Activity**: id, name, quick-button set, display order, archived flag, created date.
- **Entry**: id, activity id, amount, timestamp, created and updated dates.
- **Settings**: week start day.

Totals and charts are computed from entries, so editing or backdating an entry updates every view.

## Later (not in the prototype)

- Daily goals and targets
- Streaks
- Reminders
- Sync across devices / accounts
- Multiple users

## Open questions

- Tech stack for the build (to decide when building starts).
- Which further chart types to add after the prototype.
