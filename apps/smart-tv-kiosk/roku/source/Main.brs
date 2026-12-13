' Smarter.Poker Commander TV - Roku BrightScript Pairing & Status Launcher Companion
' Checks Commander /api/health, displays pairing instructions for commander.smarter.poker/tv,
' and keeps the Roku TV awake during staging/commissioning.

sub Main()
    screen = CreateObject("roSGScreen")
    m.port = CreateObject("roMessagePort")
    screen.SetMessagePort(m.port)

    scene = screen.CreateScene("Scene")
    scene.backgroundColor = "0x040D18FF"
    scene.backgroundURI = ""

    title = scene.CreateChild("Label")
    title.text = "SMARTER.POKER COMMANDER TV"
    title.translation = [160, 180]
    title.width = 1600
    title.horizAlign = "center"
    title.color = "0xF2F7FFFF"

    subtitle = scene.CreateChild("Label")
    subtitle.text = "Open commander.smarter.poker/tv On Fire TV Or Connected HDMI Display"
    subtitle.translation = [160, 290]
    subtitle.width = 1600
    subtitle.horizAlign = "center"
    subtitle.color = "0xBDD0E2FF"

    statusLabel = scene.CreateChild("Label")
    statusLabel.text = "Checking Commander Health..."
    statusLabel.translation = [160, 420]
    statusLabel.width = 1600
    statusLabel.horizAlign = "center"
    statusLabel.color = "0xFFFFFFFF"

    guideLabel = scene.CreateChild("Label")
    guideLabel.text = "Roku TV Picture Size: Direct | Auto Power Savings: Off | Press OK To Re-Check"
    guideLabel.translation = [160, 560]
    guideLabel.width = 1600
    guideLabel.horizAlign = "center"
    guideLabel.color = "0x9FB3C8FF"

    screen.Show()

    CheckCommanderHealth(statusLabel)

    while true
        msg = wait(30000, m.port)
        if msg = invalid
            CheckCommanderHealth(statusLabel)
        else if type(msg) = "roSGScreenEvent"
            if msg.isScreenClosed() then exit while
        end if
    end while
end sub

sub CheckCommanderHealth(statusLabel as object)
    xfer = CreateObject("roUrlTransfer")
    xfer.SetCertificatesFile("common:/certs/ca-bundle.crt")
    xfer.InitClientCertificates()
    xfer.SetUrl("https://commander.smarter.poker/api/health")
    body = xfer.GetToString()
    if body <> invalid and Len(body) > 0
        statusLabel.text = "Commander Online - Ready For HDMI / TV Pairing At commander.smarter.poker/tv"
    else
        statusLabel.text = "Commander Unreachable - Retrying Every 30 Seconds..."
    end if
end sub
