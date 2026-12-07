import { trackingCreditService } from "../src/services/tracking-credit.service";

async function main() {
  console.log("\n=======================================================");
  console.log(" 🔄 VEGAMART SYNCING MISSED ORDER TRACKING CREDITS");
  console.log("=======================================================");

  try {
    const result = await trackingCreditService.syncMissedOrders(true);
    const { wallet } = await trackingCreditService.listUsageLogs({ page: 1, per_page: 1 });

    console.log(`• Orders Synced      : ${result.syncedCount}`);
    console.log(`• Credits Deducted   : ${result.creditsDeducted}`);
    console.log(`• Current Balance    : ${wallet.balance.toLocaleString()} Credits`);
    console.log(`• Total Used         : ${wallet.total_used.toLocaleString()} Credits`);
    console.log("=======================================================\n");
    process.exit(0);
  } catch (err: any) {
    console.error("❌ Sync failed:", err?.message || err);
    process.exit(1);
  }
}

main();
