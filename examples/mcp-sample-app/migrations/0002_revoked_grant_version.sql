-- Revocation events carry the grant version; a grant reactivated by a new consent issues tokens with a higher version.
ALTER TABLE revoked_grants ADD COLUMN grant_version INTEGER;
