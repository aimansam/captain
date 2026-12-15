#!/usr/bin/env python3
"""Selenium smoke/e2e for Captain: update all projects, then patch all patchable images.

Requirements: `pip install selenium` and a Chrome/Chromium binary + matching chromedriver.
Env:
  CAPTAIN_URL      Captain base URL (default http://127.0.0.1:8787)
  CAPTAIN_PASSWORD admin password (required unless CAPTAIN_PASSWORD_FILE is set)
  CAPTAIN_PASSWORD_FILE  path to a file containing the password
  CHROME_BINARY    optional path to a Chrome/Chromium binary
  HEADLESS         set to "0" to run headed (default "1")
"""
import os
import time

from selenium import webdriver
from selenium.common.exceptions import StaleElementReferenceException
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.common.by import By
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait

URL = os.environ.get('CAPTAIN_URL', 'http://127.0.0.1:8787').rstrip('/')
password = os.environ.get('CAPTAIN_PASSWORD') or (
    open(os.environ['CAPTAIN_PASSWORD_FILE']).read().strip()
    if os.environ.get('CAPTAIN_PASSWORD_FILE') else None
)
if not password:
    raise SystemExit('set CAPTAIN_PASSWORD or CAPTAIN_PASSWORD_FILE')


def log(msg):
    print(msg, flush=True)


def make_driver():
    opts = Options()
    binary = os.environ.get('CHROME_BINARY')
    if binary:
        opts.binary_location = binary
    if os.environ.get('HEADLESS', '1') != '0':
        opts.add_argument('--headless=new')
    opts.add_argument('--no-sandbox')
    opts.add_argument('--disable-dev-shm-usage')
    opts.add_argument('--window-size=1440,1000')
    return webdriver.Chrome(options=opts)


class Page:
    def __init__(self, driver):
        self.d = driver
        self.wait = WebDriverWait(driver, 30)

    def buttons(self):
        out = []
        try:
            els = self.d.find_elements(By.TAG_NAME, 'button')
        except StaleElementReferenceException:
            return out
        for b in els:
            try:
                out.append((b.text.strip(), b.get_attribute('disabled'), b))
            except StaleElementReferenceException:
                pass
        return out

    def click(self, text, exact=True):
        deadline = time.time() + 40
        while time.time() < deadline:
            for label, disabled, el in self.buttons():
                matches = label == text if exact else text in label
                if matches and not disabled:
                    try:
                        el.click()
                        return True
                    except StaleElementReferenceException:
                        pass
            time.sleep(0.5)
        raise AssertionError(f'button not clickable: {text}')

    def text(self):
        for _ in range(10):
            try:
                return self.d.find_element(By.TAG_NAME, 'main').text
            except StaleElementReferenceException:
                time.sleep(0.3)
        return ''


def wait_for(cond, timeout, step=2.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            value = cond()
        except StaleElementReferenceException:
            value = None
        if value:
            return value
        time.sleep(step)
    return None


def main():
    d = make_driver()
    p = Page(d)
    try:
        d.get(URL)
        p.wait.until(EC.presence_of_element_located((By.CSS_SELECTOR, 'input[type="password"]'))).send_keys(password)
        d.find_element(By.CSS_SELECTOR, 'button[type="submit"]').click()
        p.wait.until(EC.presence_of_element_located((By.CSS_SELECTOR, 'nav[aria-label="Main"]')))
        log('logged in')

        d.find_element(By.CSS_SELECTOR, 'a[href$="#/security/updates"]').click()
        p.wait.until(EC.presence_of_element_located((By.XPATH, "//h2[contains(text(),'Deploy catalog')]")))
        log('updates page open')

        p.click('Check for updates', exact=False)
        log('update check queued')

        def update_done():
            main = p.text()
            if 'Checking' in main or 'Checking…' in main:
                return None
            for label, disabled, _ in p.buttons():
                if 'Update all' in label:
                    return (label, disabled, main)
            return None

        result = wait_for(update_done, 120)
        if not result:
            raise AssertionError('update check never finished')
        label, disabled, main = result
        log('update summary: ' + main.split('Automatic updates')[0].replace('\n', ' | ')[:400])

        if label and not disabled and 'images have an update' in main:
            p.click(label)
            p.wait.until(EC.presence_of_element_located((By.CSS_SELECTOR, '.confirm-box')))
            confirm = d.find_element(By.CSS_SELECTOR, '.confirm-box')
            log('confirm: ' + confirm.text.replace('\n', ' | ')[:300])
            start = [b for b in confirm.find_elements(By.TAG_NAME, 'button') if b.text.startswith('Update ')][0]
            log('starting ' + start.text)
            start.click()

            def batch_done():
                main = p.text()
                if 'Updating ' in main:
                    return None
                if 'Recent runs' in main and ('updated ' in main or 'failed ' in main):
                    return main
                return None

            wait_for(batch_done, 300)
            log('update all result: ' + p.text()[:600].replace('\n', ' | '))
        else:
            log('no eligible updates: ' + label)

        d.find_element(By.CSS_SELECTOR, 'a[href$="#/security/vulns"]').click()
        p.wait.until(EC.presence_of_element_located((By.XPATH, "//h2[contains(text(),'Images in use')]")))
        p.wait.until(EC.presence_of_element_located((By.CSS_SELECTOR, '.img')))
        patch_buttons = [(l, dis) for l, dis, _ in p.buttons() if l in ('Patch all', 'Patching…')]
        log('patch buttons: ' + str(patch_buttons))
        if patch_buttons and patch_buttons[0][0] == 'Patch all' and not patch_buttons[0][1]:
            p.click('Patch all')
            log('patch all queued')

            def patch_done():
                main = p.text()
                buttons = [(l, dis) for l, dis, _ in p.buttons() if l in ('Patch all', 'Patching…')]
                busy = ('Patching…' in main or 'Switching…' in main or 'patch queued' in main)
                if buttons and buttons[0][0] == 'Patch all' and not busy:
                    return main
                return None

            wait_for(patch_done, 300)
            log('patch all state: ' + p.text()[:700].replace('\n', ' | '))

            d.find_element(By.CSS_SELECTOR, 'a[href$="#/security/updates"]').click()
            p.wait.until(EC.presence_of_element_located((By.XPATH, "//h2[contains(text(),'Recent actions')]")))
            time.sleep(1)
            log('recent actions patch/update present: ' + str(('patch' in p.text(), 'update' in p.text())))
        else:
            log('no patchable image to patch')

        severe = [l for l in d.get_log('browser') if l['level'] in ('SEVERE', 'ERROR')]
        log('browser console errors: ' + str(len(severe)))
        for line in severe[:5]:
            log('  ' + line['message'][:200])
        log('SELENIUM UPDATE+PATCH COMPLETE')
    finally:
        d.quit()


if __name__ == '__main__':
    main()
