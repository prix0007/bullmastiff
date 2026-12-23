-- add-assistant (tasks 6.4, D16): a contact's company, set by hand or by an accepted assistant
-- `contact.update`. Empty for every existing contact. The address column is never changed.
ALTER TABLE contacts ADD COLUMN company TEXT NOT NULL DEFAULT '';
