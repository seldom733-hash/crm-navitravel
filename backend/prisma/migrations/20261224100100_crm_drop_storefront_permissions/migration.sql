-- Permissions of the removed storefront features: reverse marketplace,
-- partner storefronts, public seller profiles and partner self-registration.
-- Role grants go with them (RolePermission cascades on delete).
DELETE FROM "security"."Permission"
WHERE "code" LIKE 'reverse.%'
   OR "code" LIKE 'storefront.%'
   OR "code" LIKE 'seller_public_profile.%'
   OR "code" LIKE 'partner.onboarding.%';
