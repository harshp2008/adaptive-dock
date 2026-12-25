# Shortcuts for packaging and installing Adaptive Dock.
UUID = adaptive-dock@harsh.patel

# Build the release archive. install.sh downloads the release asset by this exact name.
zip:
	cd extension/$(UUID) && zip -r ../../$(UUID).shell-extension.zip .

# Install the extension for the current user.
install:
	./install.sh
