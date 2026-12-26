import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

const PresaleModule = buildModule("PresaleModule", (m) => {
  const sugarCoinAddress = m.getParameter(
    "sugarCoinAddress",
    "0x17E0a4B5a62C0fF8FeF8F09c4D0F18574C7AD22D",
  );
  const usdtAddress = m.getParameter(
    "usdtAddress",
    "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2",
  );
  const usdcAddress = m.getParameter(
    "usdcAddress",
    "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  );
  const priceFeedAddress = m.getParameter(
    "priceFeedAddress",
    "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70",
  );

  const presale = m.contract("Presale", [
    sugarCoinAddress,
    usdtAddress,
    usdcAddress,
    priceFeedAddress,
  ]);

  return { presale };
});

export default PresaleModule;
