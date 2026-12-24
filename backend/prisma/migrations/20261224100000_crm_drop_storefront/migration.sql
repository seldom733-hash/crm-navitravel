-- Navitravel CRM has no storefront. Drops the tables that only the removed
-- storefront used: reverse marketplace (buyer requests, seller proposals),
-- page constructor, partner storefronts with their media and subscriptions,
-- public seller profiles, behavioural events of the public site, partner
-- self-registration applications and the unused workspace layouts.
-- All of them were empty in the demo database. Irreversible: back up a
-- production database before applying.

-- DropForeignKey
ALTER TABLE "catalog"."PublicSellerProfileProposal" DROP CONSTRAINT "PublicSellerProfileProposal_profileId_fkey";

-- DropForeignKey
ALTER TABLE "catalog"."StorefrontSubscription" DROP CONSTRAINT "StorefrontSubscription_storefrontId_fkey";

-- DropForeignKey
ALTER TABLE "catalog"."StorefrontSubscription" DROP CONSTRAINT "StorefrontSubscription_planId_fkey";

-- DropForeignKey
ALTER TABLE "catalog"."SubscriptionContract" DROP CONSTRAINT "SubscriptionContract_subscriptionId_fkey";

-- DropForeignKey
ALTER TABLE "catalog"."SubscriptionContract" DROP CONSTRAINT "SubscriptionContract_planId_fkey";

-- DropForeignKey
ALTER TABLE "catalog"."SubscriptionInvoice" DROP CONSTRAINT "SubscriptionInvoice_contractId_fkey";

-- DropForeignKey
ALTER TABLE "catalog"."SubscriptionInvoice" DROP CONSTRAINT "SubscriptionInvoice_subscriptionId_fkey";

-- DropForeignKey
ALTER TABLE "catalog"."SubscriptionPayment" DROP CONSTRAINT "SubscriptionPayment_invoiceId_fkey";

-- DropForeignKey
ALTER TABLE "catalog"."StorefrontMedia" DROP CONSTRAINT "StorefrontMedia_storefrontId_fkey";

-- DropForeignKey
ALTER TABLE "security"."PartnerApplication" DROP CONSTRAINT "PartnerApplication_userId_fkey";

-- DropForeignKey
ALTER TABLE "security"."PartnerApplicationHistory" DROP CONSTRAINT "PartnerApplicationHistory_applicationId_fkey";

-- DropForeignKey
ALTER TABLE "reverse"."SellerCapabilityHistory" DROP CONSTRAINT "SellerCapabilityHistory_capabilityId_fkey";

-- DropForeignKey
ALTER TABLE "reverse"."BuyerRequestDistribution" DROP CONSTRAINT "BuyerRequestDistribution_buyerRequestId_fkey";

-- DropForeignKey
ALTER TABLE "reverse"."BuyerRequestHistory" DROP CONSTRAINT "BuyerRequestHistory_requestId_fkey";

-- DropForeignKey
ALTER TABLE "reverse"."SellerProposal" DROP CONSTRAINT "SellerProposal_buyerRequestId_fkey";

-- DropForeignKey
ALTER TABLE "reverse"."SellerProposal" DROP CONSTRAINT "SellerProposal_distributionId_fkey";

-- DropForeignKey
ALTER TABLE "reverse"."SellerProposalHistory" DROP CONSTRAINT "SellerProposalHistory_proposalId_fkey";

-- DropForeignKey
ALTER TABLE "security"."UserWorkspaceLayout" DROP CONSTRAINT "UserWorkspaceLayout_userId_fkey";

-- DropForeignKey
ALTER TABLE "constructor"."ConstructorPageSection" DROP CONSTRAINT "ConstructorPageSection_pageId_fkey";

-- DropForeignKey
ALTER TABLE "constructor"."ConstructorPageVersion" DROP CONSTRAINT "ConstructorPageVersion_pageId_fkey";

-- DropForeignKey
ALTER TABLE "constructor"."ConstructorPageAuditLog" DROP CONSTRAINT "ConstructorPageAuditLog_pageId_fkey";

-- DropTable
DROP TABLE "catalog"."PublicSellerProfile";

-- DropTable
DROP TABLE "catalog"."PublicSellerProfileProposal";

-- DropTable
DROP TABLE "catalog"."PartnerStorefront";

-- DropTable
DROP TABLE "catalog"."StorefrontSubscriptionPlan";

-- DropTable
DROP TABLE "catalog"."StorefrontSubscription";

-- DropTable
DROP TABLE "catalog"."SubscriptionContract";

-- DropTable
DROP TABLE "catalog"."SubscriptionInvoice";

-- DropTable
DROP TABLE "catalog"."SubscriptionPayment";

-- DropTable
DROP TABLE "catalog"."StorefrontMedia";

-- DropTable
DROP TABLE "catalog"."StorefrontBehavioralEvent";

-- DropTable
DROP TABLE "catalog"."MarketplaceBehavioralEvent";

-- DropTable
DROP TABLE "security"."PartnerApplication";

-- DropTable
DROP TABLE "security"."PartnerApplicationHistory";

-- DropTable
DROP TABLE "reverse"."SellerCapability";

-- DropTable
DROP TABLE "reverse"."SellerCapabilityHistory";

-- DropTable
DROP TABLE "reverse"."BuyerRequest";

-- DropTable
DROP TABLE "reverse"."BuyerRequestDistribution";

-- DropTable
DROP TABLE "reverse"."BuyerRequestHistory";

-- DropTable
DROP TABLE "reverse"."SellerProposal";

-- DropTable
DROP TABLE "reverse"."SellerProposalHistory";

-- DropTable
DROP TABLE "security"."UserWorkspaceLayout";

-- DropTable
DROP TABLE "constructor"."ConstructorPage";

-- DropTable
DROP TABLE "constructor"."ConstructorPageSection";

-- DropTable
DROP TABLE "constructor"."ConstructorPageVersion";

-- DropTable
DROP TABLE "constructor"."ConstructorPageAuditLog";

-- DropEnum
DROP TYPE "catalog"."SellerVisibilityMode";

-- DropEnum
DROP TYPE "catalog"."SellerProfileStatus";

-- DropEnum
DROP TYPE "catalog"."SellerProposalStatus";

-- DropEnum
DROP TYPE "catalog"."StorefrontStatus";

-- DropEnum
DROP TYPE "catalog"."StorefrontEntitlementStatus";

-- DropEnum
DROP TYPE "catalog"."StorefrontPlanType";

-- DropEnum
DROP TYPE "catalog"."BillingInterval";

-- DropEnum
DROP TYPE "catalog"."SubscriptionInvoiceStatus";

-- DropEnum
DROP TYPE "catalog"."SubscriptionPaymentStatus";

-- DropEnum
DROP TYPE "catalog"."StorefrontSubscriptionStatus";

-- DropEnum
DROP TYPE "catalog"."StorefrontMediaKind";

-- DropEnum
DROP TYPE "catalog"."StorefrontBehavioralEventType";

-- DropEnum
DROP TYPE "catalog"."AcquisitionSource";

-- DropEnum
DROP TYPE "catalog"."MarketplaceBehavioralEventType";

-- DropEnum
DROP TYPE "security"."ApplicantType";

-- DropEnum
DROP TYPE "security"."PartnerApplicationStatus";

-- DropEnum
DROP TYPE "reverse"."CapabilityStatus";

-- DropEnum
DROP TYPE "reverse"."BuyerRequestStatus";

-- DropEnum
DROP TYPE "reverse"."ProposalStatus";


-- The reverse-marketplace and page-constructor schemas are empty now.
-- No CASCADE: if anything unexpected is left in them, the migration stops.
DROP SCHEMA IF EXISTS "reverse";
DROP SCHEMA IF EXISTS "constructor";
