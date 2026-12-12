import { loadScripts, hasBundledBlueprint } from "./blueprint.js";
import { alwaysFailAddress, mintTusdParts, tusdPolicy } from "./tusd.js";
import { createContractFromEnv, loadEnv, topupOnDevnet, type OffchainEnv } from "./node.js";
import { StreamflowContract } from "./streamflow.js";
import { assertTusdRecipients, parseMinutes, parsePositiveInt, parseUnit } from "./cliArgs.js";
import { describePlatformFee, type PlatformFee } from "./fee.js";

const feeLine = (fee: PlatformFee | null) =>
  fee
    ? `${fee.bps} bps (${fee.bps / 100} %) of every created total + ${fee.fixedLovelace} lovelace fixed, to ${fee.address}`
    : "disabled";

// Command line for the protocol (`just -f off-chain/Justfile <recipe>`).
//
//   status                                   blueprint + configuration
//   info                                     addresses and policy ids (for the README)
//   deploy-reference                         publish the stream reference script
//   mint-tusd <amount> [address ...]         mint test tUSD (units, 6 decimals)
//   create-stream <beneficiary> <unit|lovelace> <amount> <minutes>
//   list                                     genuine streams with live amounts
//   claim <sealName>
//   cancel-early <sealName> <beneficiaryBaseAddress>
//   recover <sealName>
//
// Nothing here prints secrets. On preprod every command that submits spends
// real (test) funds of the MNEMONIC wallet.

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

function requireEnv(): OffchainEnv {
  if (!hasBundledBlueprint()) {
    throw new Error("No blueprint bundled. Build on-chain first: just build (project root)");
  }
  const r = loadEnv();
  if (!r.ok) throw new Error(`Invalid configuration: ${r.missing.join(", ")}`);
  if (r.missing.length) throw new Error(`Missing configuration: ${r.missing.join(", ")}. See off-chain/.env.example`);
  return r.env;
}

function status(): void {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled. Build the on-chain component first: just build");
    return;
  }
  const s = loadScripts();
  console.log(`stream script hash (= seal policy id): ${s.stream.hash}`);
  console.log(`linear_vesting script hash:            ${s.vesting.hash}`);
  const r = loadEnv();
  if (!r.ok) return console.log(`Invalid configuration: ${r.missing.join(", ")}`);
  console.log(`network: ${r.env.network}; connection: ${r.env.provider?.kind ?? "none"}`);
  console.log(`platform fee: ${feeLine(r.env.fee)}`);
  if (r.missing.length) console.log(`To submit transactions set: ${r.missing.join(", ")}`);
}

async function info(): Promise<void> {
  const r = loadEnv();
  if (!r.ok) throw new Error(r.missing.join(", "));
  const s = loadScripts();
  const env = r.env;
  const out: Record<string, string> = {
    network: env.network,
    streamScriptHash: s.stream.hash,
    sealPolicyId: s.stream.hash,
    linearVestingScriptHash: s.vesting.hash,
    referenceScriptParkingAddress: alwaysFailAddress(env.networkId),
  };
  if (env.provider && env.mnemonic) {
    const { contract, wallet } = await createContractFromEnv(env);
    out.streamAddress = contract.streamAddress;
    out.linearVestingAddress = contract.vestingAddress;
    out.tusdPolicyId = tusdPolicy(await wallet.getChangeAddress()).policyId;
    if (env.streamReference) out.streamReferenceUtxo = env.streamReference;
  } else {
    out.note = "Set MNEMONIC and a connection to also print addresses and the tUSD policy id";
  }
  console.log(json(out));
}

async function main(): Promise<void> {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === undefined || cmd === "status") return status();
  if (cmd === "info") return info();

  const env = requireEnv();
  const { contract, wallet, provider } = await createContractFromEnv(env);
  const me = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, me, "10000")) console.log("Funded the wallet from the devnet faucet.");

  const submit = async (built: Awaited<ReturnType<StreamflowContract["claim"]>>) => {
    await built.sign();
    await built.submit();
    console.log(`submitted: ${built.txHash}`);
    return built;
  };
  const stream = async (seal: string) => {
    const s = await contract.findStream(seal);
    if (!s) throw new Error(`No genuine stream with seal ${seal}`);
    return s;
  };

  switch (cmd) {
    case "deploy-reference": {
      const built = await submit(await contract.deployStreamReference());
      const idx = built.outputs.findIndex((o) => o.label === "reference");
      console.log(`Set STREAM_REFERENCE_UTXO="${built.txHash}#${idx}" (with the quotes) in off-chain/.env once confirmed.`);
      return;
    }
    case "mint-tusd": {
      const amount = parsePositiveInt("amount", args[0]);
      const to = args.length > 1 ? args.slice(1) : [me];
      assertTusdRecipients(to, env.networkId);
      const policy = tusdPolicy(me);
      const built = await contract.builder.build(mintTusdParts(policy, to.map((address) => ({ address, amount }))), { payer: wallet });
      await submit(built);
      console.log(`tUSD unit: ${policy.unit}`);
      return;
    }
    case "create-stream": {
      const [beneficiary, unitArg, amountArg, minutesArg] = args;
      if (!beneficiary) throw new Error("usage: create-stream <beneficiary> <unit|lovelace> <amount> <minutes>");
      const asset = parseUnit(unitArg);
      const amount = parsePositiveInt("amount", amountArg);
      const minutes = parseMinutes(minutesArg);
      const now = Date.now();
      const end = now + minutes * 60_000;
      const { built, sealNames, platformFee } = await contract.createStreams([
        { beneficiary, vesting: [{ ...asset, total: amount }], startTime: now, endTime: end, recoveryTime: end + 7 * 24 * 3600_000 },
      ]);
      // Shown BEFORE signing.
      console.log(`stream: ${amount} of ${unitArg} to ${beneficiary} over ${minutes} min`);
      console.log(`platform fee: ${describePlatformFee(platformFee)}`);
      console.log(`network fee: ${built.fee} lovelace`);
      await submit(built);
      console.log(`seal: ${sealNames[0]}`);
      return;
    }
    case "list": {
      const now = Date.now();
      for (const s of await contract.listStreams()) console.log(json({ seal: s.sealName, ref: s.utxo.input, ...contract.view(s, now) }));
      return;
    }
    case "claim": {
      const s = await stream(args[0] ?? "");
      console.log(json(contract.previewClaim(s)));
      await submit(await contract.claim([s]));
      return;
    }
    case "cancel-early": {
      const s = await stream(args[0] ?? "");
      if (!args[1]) throw new Error("usage: cancel-early <sealName> <beneficiaryBaseAddress>");
      console.log(json(contract.previewCancelEarly(s)));
      await submit(await contract.cancelEarly([{ stream: s, beneficiaryAddress: args[1] }]));
      return;
    }
    case "recover": {
      await submit(await contract.recover([await stream(args[0] ?? "")]));
      return;
    }
    default:
      throw new Error(`Unknown command "${cmd}"`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
