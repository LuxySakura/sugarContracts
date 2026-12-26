$ErrorActionPreference = "Stop"

$apiUrl = "https://api.etherscan.io/v2/api?chainid=$($env:VERIFY_CHAIN_ID)"
$sourceCode = [System.IO.File]::ReadAllText(
  $env:VERIFY_COMPILER_INPUT_PATH,
  [System.Text.Encoding]::UTF8
)

$submitBody = @{
  module = "contract"
  action = "verifysourcecode"
  apikey = $env:ETHERSCAN_API_KEY
  contractaddress = $env:VERIFY_CONTRACT_ADDRESS
  sourceCode = $sourceCode
  codeformat = "solidity-standard-json-input"
  contractname = $env:VERIFY_CONTRACT_NAME
  compilerversion = $env:VERIFY_COMPILER_VERSION
  constructorArguements = $env:VERIFY_CONSTRUCTOR_ARGUMENTS
  licenseType = "3"
}

Write-Host "Submitting SugarVesting verification to Etherscan V2..."
$response = Invoke-RestMethod `
  -Method Post `
  -Uri $apiUrl `
  -Body $submitBody `
  -TimeoutSec 60

if ($response.status -ne "1") {
  if ($response.result -match "Already Verified") {
    Write-Host "SugarVesting is already verified."
    exit 0
  }

  throw "Etherscan submission failed: $($response.result)"
}

$guid = $response.result
Write-Host "Verification submitted. GUID: $guid"

for ($attempt = 1; $attempt -le 20; $attempt++) {
  Start-Sleep -Seconds 5

  $statusBody = @{
    module = "contract"
    action = "checkverifystatus"
    guid = $guid
    apikey = $env:ETHERSCAN_API_KEY
  }
  $status = Invoke-RestMethod `
    -Method Get `
    -Uri $apiUrl `
    -Body $statusBody `
    -TimeoutSec 30

  if ($status.status -eq "1") {
    Write-Host "SugarVesting verification succeeded."
    Write-Host "https://sepolia.basescan.org/address/$($env:VERIFY_CONTRACT_ADDRESS)#code"
    exit 0
  }

  if ($status.result -notmatch "Pending in queue") {
    throw "Etherscan verification failed: $($status.result)"
  }

  Write-Host "Verification pending ($attempt/20)..."
}

throw "Etherscan verification timed out while waiting for the result."
