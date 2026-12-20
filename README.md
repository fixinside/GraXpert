# GraXpert Panel for PixInsight

A PixInsight script that controls a locally installed GraXpert 4 (4.0.0 or newer).

![GraXpert Panel](images/graxpertpanel.png)

## Repository URL

```
https://raw.githubusercontent.com/fixinside/GraXpert/main/
```

## Installing from the repository

1. In PixInsight, open **Resources > Updates > Manage Repositories**.
2. Click **Add**, paste the URL above and confirm with **OK**. Close the window with **Done**.
3. Choose **Resources > Updates > Check for Updates**, select the *GraXpert Panel* package and click **Apply**.

   PixInsight then warns that the update repository has no valid signature. This repository isn't signed, so the warning is expected. Click **Yes** to download the package.

   ![Warning: the update repository has no valid signature](images/missingsignature.png)

4. Restart PixInsight if it asks you to.
5. The script is now under **Script > Utilities > GraXpert**.

From then on, **Check for Updates** gets you new versions automatically.

If you previously added the script by hand through *Script > Feature Scripts… > Add*, remove that entry there, so the script doesn't appear twice in the menu.
