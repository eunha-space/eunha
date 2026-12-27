-- Whether the ad's menu offers to hide it (`crate::ads`). One that cannot be
-- hidden is shown to those who hid it before too; their hides are kept, for
-- when it can be hidden again.
ALTER TABLE eunha.ads ADD COLUMN hideable boolean NOT NULL DEFAULT true;
